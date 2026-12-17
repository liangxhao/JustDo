using System;
using System.Collections.Generic;
using System.IO;
using System.IO.Pipes;
using System.Text;
using System.Text.RegularExpressions;
using System.Web.Script.Serialization;

internal static class NativeHost {
  private const int Limit = 4096;
  private static readonly UTF8Encoding Utf8 = new UTF8Encoding(false, true);
  private static readonly JavaScriptSerializer Json = new JavaScriptSerializer { MaxJsonLength = Limit, RecursionLimit = 8 };

  private static int Main(string[] args) {
    using (var input = new BinaryReader(Console.OpenStandardInput()))
    using (var output = new BinaryWriter(Console.OpenStandardOutput())) {
      while (true) {
        int length;
        try { length = input.ReadInt32(); }
        catch (EndOfStreamException) { return 0; }
        if (length < 1 || length > Limit) return 0;
        byte[] message = input.ReadBytes(length);
        if (message.Length != length) return 0;
        string reply = Handle(args, message);
        byte[] bytes = Utf8.GetBytes(reply);
        output.Write(bytes.Length);
        output.Write(bytes);
        output.Flush();
      }
    }
  }

  private static string Handle(string[] args, byte[] message) {
    object id = null;
    string method = null;
    try {
      var directory = AppDomain.CurrentDomain.BaseDirectory;
      var manifest = Json.Deserialize<Dictionary<string, object>>(File.ReadAllText(Path.Combine(directory, "host.json")));
      var origins = manifest["allowed_origins"] as System.Collections.IList;
      if (args.Length == 0 || origins == null || origins.Count != 1 || !Equals(args[0], origins[0]))
        return "{\"error\":\"unavailable\"}";

      var request = Json.Deserialize<Dictionary<string, object>>(Utf8.GetString(message));
      object version;
      object kind;
      bool pair = request != null && request.Count == 2 && request.TryGetValue("type", out kind) && Equals(kind, "pair")
        && request.TryGetValue("version", out version) && Equals(version, 2);
      if (!pair) {
        if (request == null || !request.TryGetValue("jsonrpc", out version) || !Equals(version, "2.0") ||
            !request.TryGetValue("id", out id) || !(id is string || id is int) ||
            !request.TryGetValue("method", out kind) || !(kind is string))
          return "{\"error\":\"unavailable\"}";
        method = (string)kind;
        if (method != "codexRuntime/hello" && method != "codexRuntime/ensure")
          return RpcError(id, -32601, "METHOD_NOT_FOUND");
      }

      string[] rendezvous = File.ReadAllLines(Path.Combine(directory, "rendezvous.txt"));
      if (rendezvous.Length != 2 || args[0] != rendezvous[0] ||
          !Regex.IsMatch(rendezvous[1], @"\Abrowser-control-[0-9a-f]{64}\z", RegexOptions.IgnoreCase))
        throw new InvalidDataException();
      return Call(rendezvous[1], pair ? "pair" : Json.Serialize(request));
    } catch (Exception) {
      return method == null ? "{\"error\":\"unavailable\"}" : RpcError(id, -32603, "APP_NOT_RUNNING");
    }
  }

  private static string RpcError(object id, int code, string reason) {
    return Json.Serialize(new { jsonrpc = "2.0", id, error = new { code, message = reason, data = new { code = reason } } });
  }

  private static string Call(string name, string line) {
    using (var pipe = new NamedPipeClientStream(".", name, PipeDirection.InOut)) {
      pipe.Connect(1500);
      byte[] request = Utf8.GetBytes(line + "\n");
      pipe.Write(request, 0, request.Length);
      pipe.Flush();
      using (var buffer = new MemoryStream()) {
        for (int i = 0; i < Limit; i++) {
          int next = pipe.ReadByte();
          if (next == 10) return Utf8.GetString(buffer.ToArray());
          if (next < 0) break;
          buffer.WriteByte((byte)next);
        }
      }
    }
    throw new InvalidDataException();
  }
}