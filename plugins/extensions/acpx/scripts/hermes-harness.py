"""Gateway-owned ACP tool policy for the supported Hermes installation."""

import asyncio
import hashlib
import importlib.metadata
import json
import logging
import os
from pathlib import Path
import re
import sys
from urllib.parse import urlsplit


REVISION = "dce1e9b37581dd62e480a9064dc04a709c2940d3"
ACP_VERSION = "0.9.0"
MCP_VERSION = "2.0.0"
MCP_SERVER = "runtime-tools"
TOOL_PREFIX = "mcp__runtime_tools__"
MAX_PROFILE_FILE_BYTES = 512 * 1024


def read_profile_file(filename):
    try:
        with filename.open("rb") as source:
            raw = source.read(MAX_PROFILE_FILE_BYTES + 1)
    except FileNotFoundError:
        return ""
    if len(raw) > MAX_PROFILE_FILE_BYTES:
        raise ValueError("Hermes profile file is too large.")
    return raw.decode("utf-8-sig")


def configured_context(providers, selected, model, endpoint):
    if "context_length" in selected:
        return selected["context_length"]
    matches = []
    for provider in providers:
        if provider["base_url"].rstrip("/") != endpoint or not isinstance(provider.get("models"), dict):
            continue
        model_config = provider["models"].get(model)
        if isinstance(model_config, dict) and "context_length" in model_config:
            matches.append(model_config["context_length"])
    return matches[0] if len(matches) == 1 else None


def configured_key(source, selected, endpoint, url):
    from dotenv import dotenv_values
    from hermes_cli.config import custom_endpoint_key_env
    from io import StringIO

    key = selected.get("api_key")
    pointer = selected.get("key_env") or selected.get("api_key_env")
    reference = re.fullmatch(r"\$\{(?:env:)?([A-Za-z_]\w*)\}", key) if isinstance(key, str) else None
    if pointer or reference:
        # The CLI binds this explicit credential to the custom endpoint's host and port.
        identity = f"{url.hostname}_{url.port}" if url.port else url.hostname
        name = custom_endpoint_key_env(identity)
        if ((pointer and (not isinstance(pointer, str) or pointer.strip() != name)) or
                (reference and reference[1] != name)):
            raise ValueError("The Hermes route needs its own credential reference.")
        credentials = dotenv_values(stream=StringIO(read_profile_file(source / ".env")), interpolate=False)
        resolved = credentials.get(name)
        if pointer and key and not reference and key != resolved:
            raise ValueError("Conflicting credentials were configured for this Hermes route.")
        return resolved
    if key:
        return key
    if os.environ.get("OPENAI_BASE_URL", "").rstrip("/") == endpoint:
        key = os.environ.get("OPENAI_API_KEY")
    if key:
        return key
    credentials = dotenv_values(stream=StringIO(read_profile_file(source / ".env")), interpolate=False)
    if (credentials.get("OPENAI_BASE_URL") or "").rstrip("/") == endpoint:
        return credentials.get("OPENAI_API_KEY")


def resolve_route():
    from hermes_cli.config import get_compatible_custom_providers, get_custom_provider_api_mode
    from ruamel.yaml import YAML

    source = Path(os.environ["AGENT_RUNTIME_HERMES_CONFIG_HOME"]).resolve(strict=True)
    if source == Path(os.environ["HERMES_HOME"]).resolve(strict=True):
        raise ValueError("The Hermes profile cannot be its managed session home.")
    config = YAML(typ="safe", pure=True).load(read_profile_file(source / "config.yaml"))
    if not isinstance(config, dict) or not isinstance(config.get("model"), dict):
        raise ValueError("Configure a custom Hermes model in the Hermes profile.")
    selected = config["model"]
    model = selected.get("default")
    endpoint = selected.get("base_url")
    if (selected.get("provider") != "custom" or
            not isinstance(model, str) or not re.fullmatch(r"[^\s\x00]{1,480}", model) or
            model == "default" or not isinstance(endpoint, str)):
        raise ValueError("Hermes needs an explicit custom Chat Completions model.")
    endpoint = endpoint.rstrip("/")
    url = urlsplit(endpoint)
    if (url.scheme not in {"http", "https"} or not url.hostname or url.username is not None or
            url.password is not None or url.query or url.fragment or re.search(r"[\s\x00]", endpoint)):
        raise ValueError("The configured Hermes model endpoint is invalid.")
    providers = get_compatible_custom_providers(config)
    mode = selected.get("api_mode", None)
    if mode is None:
        mode = get_custom_provider_api_mode(endpoint, custom_providers=providers, config=config) or "chat_completions"
    if mode != "chat_completions":
        raise ValueError("Hermes needs an explicit custom Chat Completions model.")
    context = configured_context(providers, selected, model, endpoint)
    if type(context) is not int or context < 64000:
        raise ValueError("Hermes needs an explicit context size of at least 64000 tokens for this model.")

    key = configured_key(source, selected, endpoint, url)
    if not isinstance(key, str) or not key.strip() or "${" in key or re.search(r"[\r\n\x00]", key):
        raise ValueError("The configured Hermes route needs a valid API key.")
    return model, endpoint, context, key


def source_version():
    from hermes_cli.version_info import get_version_info

    version = get_version_info()
    if (version.commit != REVISION or version.dirty or
            importlib.metadata.version("agent-client-protocol") != ACP_VERSION or
            importlib.metadata.version("mcp") != MCP_VERSION):
        raise ValueError("The Hermes revision or its protocol dependencies are unsupported.")
    return version.commit


def managed_config(home, model, endpoint, context):
    # Secrets stay with the in-memory model client. The fixed config only supplies
    # nonsecret model context and suppresses Hermes-specific auxiliary capabilities.
    (home / "config.yaml").write_text(json.dumps({
        "model": {
            "provider": "custom", "default": model, "base_url": endpoint,
            "context_length": context, "api_mode": "chat_completions",
        },
        "platform_toolsets": {"acp": []},
        "tools": {"tool_search": {"enabled": "off"}},
        "mcp_servers": {},
        "plugins": {"enabled": []},
        "memory": {"memory_enabled": False, "user_profile_enabled": False},
        "auxiliary": {"title_generation": {"enabled": False}},
        "agent": {"reasoning_effort": "none"},
    }), encoding="utf-8")


def run_adapter(workspace, model, endpoint, key, expected_mcp, catalog_only):
    import acp
    from acp.schema import McpServerStdio, ModelInfo, SessionModelState
    from acp_adapter.server import HermesACPAgent, _mcp_server_config
    from acp_adapter.session import SessionManager, _register_task_cwd
    from run_agent import AIAgent
    from tools.mcp_tool_discovery import get_mcp_status

    class ManagedAIAgent(AIAgent):
        def run_conversation(self, *args, **kwargs):
            try:
                return super().run_conversation(*args, **kwargs)
            except Exception:
                return {"completed": False, "error": "Hermes model execution failed."}

    class ManagedSessions(SessionManager):
        def _get_db(self):
            if catalog_only:
                return None
            db = super()._get_db()
            if db is None:
                raise ValueError("The Hermes session database is unavailable.")
            return db

        def _make_agent(
            self, *, session_id, cwd, model=None, requested_provider=None, base_url=None,
            api_mode=None, **_rest,
        ):
            if ((model and model != selected_model) or
                    requested_provider not in {None, "custom"} or
                    (base_url and base_url.rstrip("/") != endpoint) or
                    api_mode not in {None, "chat_completions"} or Path(cwd).resolve() != workspace):
                raise ValueError("The Hermes session did not retain its managed model and workspace.")
            _register_task_cwd(session_id, str(workspace))
            agent = ManagedAIAgent(
                platform="acp", quiet_mode=True, session_id=session_id, session_db=self._get_db(),
                enabled_toolsets=[], cwd=str(workspace), model=selected_model, provider="custom",
                base_url=endpoint, api_key=key, api_mode="chat_completions",
                skip_context_files=True, skip_memory=True, skip_background_review=True,
                reasoning_config={"enabled": False}, log_prefix_chars=0,
            )
            if (agent.provider != "custom" or agent.model != selected_model or
                    str(agent.base_url).rstrip("/") != endpoint or
                    agent.api_mode != "chat_completions" or agent.valid_tool_names):
                raise ValueError("Hermes did not retain the managed route and tool policy.")
            agent._print_fn = lambda *_args, **_kwargs: None
            return agent

    class ManagedHermes(HermesACPAgent):
        async def initialize(self, *args, **kwargs):
            response = await super().initialize(*args, **kwargs)
            response.agent_info.version = REVISION
            response.auth_methods = []
            response.agent_capabilities.session_capabilities.fork = None
            return response

        async def authenticate(self, *args, **kwargs):
            raise acp.RequestError(-32601, "Configure the Hermes model in its native profile.")

        def _build_model_state(self, _state):
            return SessionModelState(
                current_model_id=model_reference,
                available_models=[ModelInfo(model_id=model_reference, name=selected_model)],
            )

        async def new_session(self, cwd, mcp_servers=None, **kwargs):
            self.check_mcp(mcp_servers)
            return await super().new_session(str(workspace), mcp_servers, **kwargs)

        async def load_session(self, cwd, session_id, mcp_servers=None, **kwargs):
            self.check_mcp(mcp_servers)
            await self.require_session(session_id)
            return await super().load_session(str(workspace), session_id, mcp_servers, **kwargs)

        async def resume_session(self, cwd, session_id, mcp_servers=None, **kwargs):
            self.check_mcp(mcp_servers)
            # Hermes normally creates a fresh session for an unknown resume id.
            await self.require_session(session_id)
            return await super().resume_session(str(workspace), session_id, mcp_servers, **kwargs)

        async def require_session(self, session_id):
            if not await asyncio.to_thread(self.session_manager.get_session, session_id):
                raise acp.RequestError(-32602, "The exact managed Hermes session is unavailable.")

        async def fork_session(self, *args, **kwargs):
            raise acp.RequestError(-32601, "Managed Hermes sessions cannot be forked.")

        @staticmethod
        def check_mcp(servers):
            if (not servers or len(servers) != 1 or
                    not isinstance(servers[0], McpServerStdio) or
                    servers[0].model_dump(by_alias=True, exclude_none=True) != expected_mcp):
                raise acp.RequestError(-32602, "The managed Hermes tool bridge was not authorized.")

        async def _register_session_mcp_servers(self, state, mcp_servers):
            self.check_mcp(mcp_servers)
            await super()._register_session_mcp_servers(state, mcp_servers)
            config = {MCP_SERVER: _mcp_server_config(mcp_servers[0])}
            if (not get_mcp_status(config)[0]["connected"] or
                    any(not name.startswith(TOOL_PREFIX) for name in state.agent.valid_tool_names)):
                raise acp.RequestError(-32603, "The Hermes managed tool surface could not be verified.")

        async def set_session_model(self, model_id, session_id, **kwargs):
            if model_id != model_reference:
                raise acp.RequestError(-32602, "The managed Hermes model is fixed.")
            await self.require_session(session_id)
            return None

        def _handle_slash_command(self, _text, _state):
            # All ACP prompt text follows the Gateway's input path.
            return None

        async def prompt(self, prompt, session_id, **kwargs):
            if catalog_only:
                raise acp.RequestError(-32601, "Hermes catalog sessions do not execute prompts.")
            return await super().prompt(prompt, session_id, **kwargs)

        async def _finish_turn(self, state, session_id, conn, result, pre_turn_hermes_id, streamed_message):
            failed = bool(result.get("error") or result.get("failure_reason") or result.get("completed") is False)
            response = await super()._finish_turn(
                state, session_id, conn, {**result, "final_response": ""} if failed else result,
                pre_turn_hermes_id, streamed_message,
            )
            if failed and response.stop_reason != "cancelled":
                raise acp.RequestError(-32603, "Hermes model execution failed.")
            return response

    selected_model = model
    model_reference = "custom:" + selected_model
    agent = ManagedHermes(ManagedSessions())
    try:
        asyncio.run(acp.run_agent(agent, use_unstable_protocol=True))
    finally:
        agent.session_manager.end_all_sessions()


def main():
    logging.disable(logging.CRITICAL)
    revision = source_version()
    model, endpoint, context, key = resolve_route()
    route = hashlib.sha256(json.dumps([model, endpoint, context]).encode()).hexdigest()
    if sys.argv[1:] == ["--inspect"]:
        print(json.dumps({"revision": revision, "modelId": "custom:" + model, "route": route}))
        return
    if sys.argv[1:] or route != os.environ.pop("AGENT_RUNTIME_HERMES_ROUTE_PIN", None):
        raise ValueError("The Hermes model route changed during preparation.")
    home = Path(os.environ["HERMES_HOME"]).resolve(strict=True)
    workspace = Path(os.environ.pop("AGENT_RUNTIME_HERMES_WORKSPACE")).resolve(strict=True)
    expected_mcp = json.loads(os.environ.pop("AGENT_RUNTIME_MCP_SERVER"))
    if not isinstance(expected_mcp, dict) or expected_mcp.get("name") != MCP_SERVER:
        raise ValueError("The Hermes managed tool bridge is missing.")
    os.environ.pop("OPENAI_API_KEY", None)
    os.environ.pop("OPENAI_BASE_URL", None)
    os.environ.pop("AGENT_RUNTIME_HERMES_CONFIG_HOME", None)
    os.environ["HERMES_ACP_SKIP_CONFIGURED_MCP"] = "1"
    empty = home / "disabled"
    empty.mkdir(mode=0o700, exist_ok=True)
    for name in ("HERMES_BUNDLED_SKILLS", "HERMES_OPTIONAL_SKILLS", "HERMES_BUNDLED_PLUGINS"):
        os.environ[name] = str(empty)
    os.environ["UV_OFFLINE"] = "1"
    os.environ["PIP_NO_INDEX"] = "1"
    os.environ["HERMES_DISABLE_LAZY_INSTALLS"] = "1"
    managed_config(home, model, endpoint, context)
    run_adapter(workspace, model, endpoint, key, expected_mcp,
                os.environ.pop("AGENT_RUNTIME_HERMES_CATALOG_ONLY") == "1")


if __name__ == "__main__":
    try:
        main()
    except Exception:
        sys.stderr.write("The managed Hermes ACP runtime did not pass its startup policy.\n")
        sys.exit(1)
