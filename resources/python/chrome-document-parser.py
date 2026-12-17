"""Extract plain text from one explicitly supplied document on stdin."""

from io import BytesIO
import os
from pathlib import PurePosixPath
import re
import sys
from xml.etree import ElementTree as ET
from zipfile import BadZipFile, ZIP_DEFLATED, ZIP_STORED, ZipFile


MAX_INPUT = 4 * 1024 * 1024
MAX_OUTPUT = 64 * 1024
MAX_MEMORY = 384 * 1024 * 1024
MAX_ZIP_ENTRIES = 2048
MAX_ZIP_EXPANSION = 32 * 1024 * 1024
MAX_XML = 8 * 1024 * 1024
MAX_PAGES = 128
MAX_ROWS = 2048
MAX_COLUMNS = 128
MAX_SHEETS = 32
OLE_SIGNATURE = bytes.fromhex("d0cf11e0a1b11ae1")


class Unsupported(Exception):
    """The selected reader does not support this document shape."""


class LimitExceeded(Exception):
    """The document exceeds a parser resource budget."""


class Encrypted(Exception):
    """A password is required to read this document."""


def memory_limit():
    if os.name != "nt":
        import resource
        resource.setrlimit(resource.RLIMIT_AS, (MAX_MEMORY, MAX_MEMORY))
        return None

    import ctypes
    from ctypes import wintypes

    class BasicLimits(ctypes.Structure):
        _fields_ = [
            ("process_time", ctypes.c_int64), ("job_time", ctypes.c_int64),
            ("flags", wintypes.DWORD), ("minimum_working_set", ctypes.c_size_t),
            ("maximum_working_set", ctypes.c_size_t), ("active_processes", wintypes.DWORD),
            ("affinity", ctypes.c_size_t), ("priority", wintypes.DWORD), ("class_", wintypes.DWORD),
        ]

    class ExtendedLimits(ctypes.Structure):
        _fields_ = [
            ("basic", BasicLimits), ("io", ctypes.c_uint64 * 6),
            ("process_memory", ctypes.c_size_t), ("job_memory", ctypes.c_size_t),
            ("peak_process_memory", ctypes.c_size_t), ("peak_job_memory", ctypes.c_size_t),
        ]

    kernel = ctypes.WinDLL("kernel32", use_last_error=True)
    kernel.CreateJobObjectW.argtypes = [ctypes.c_void_p, wintypes.LPCWSTR]
    kernel.CreateJobObjectW.restype = wintypes.HANDLE
    kernel.SetInformationJobObject.argtypes = [wintypes.HANDLE, ctypes.c_int, ctypes.c_void_p, wintypes.DWORD]
    kernel.SetInformationJobObject.restype = wintypes.BOOL
    kernel.GetCurrentProcess.restype = wintypes.HANDLE
    kernel.AssignProcessToJobObject.argtypes = [wintypes.HANDLE, wintypes.HANDLE]
    kernel.AssignProcessToJobObject.restype = wintypes.BOOL
    kernel.CloseHandle.argtypes = [wintypes.HANDLE]
    job = kernel.CreateJobObjectW(None, None)
    if not job:
        raise OSError("Could not create document parser memory limit")
    limits = ExtendedLimits()
    limits.basic.flags = 0x100  # JOB_OBJECT_LIMIT_PROCESS_MEMORY
    limits.process_memory = MAX_MEMORY
    if not kernel.SetInformationJobObject(job, 9, ctypes.byref(limits), ctypes.sizeof(limits)) or not (
        kernel.AssignProcessToJobObject(job, kernel.GetCurrentProcess())
    ):
        kernel.CloseHandle(job)
        raise OSError("Could not apply document parser memory limit")
    return job  # Hold the handle for the lifetime of this short-lived child.


def restrict_io():
    root = os.path.normcase(os.path.realpath(sys.base_prefix))
    forbidden = ("socket.", "subprocess.", "ctypes.", "winreg.", "os.startfile")

    def guard(event, args):
        if event.startswith(forbidden) or event in (
            "os.system", "os.exec", "os.posix_spawn", "os.fork", "os.forkpty",
            "os.chdir", "os.remove", "os.mkdir",
            "os.rmdir", "os.rename", "os.link", "os.symlink", "os.chmod",
            "os.chown", "os.truncate", "os.utime", "os.putenv", "os.add_dll_directory",
        ):
            raise PermissionError("Document parser I/O denied")
        if event == "open":
            filename, _mode, flags = args
            prohibited = os.O_WRONLY | os.O_RDWR | os.O_CREAT | os.O_TRUNC | os.O_APPEND
            if isinstance(filename, int) or flags & prohibited:
                raise PermissionError("Document parser file access denied")
        elif event in ("os.listdir", "os.scandir"):
            filename = args[0]
            if filename is None or isinstance(filename, int):
                raise PermissionError("Document parser file access denied")
        else:
            return
        try:
            path = os.path.normcase(os.path.abspath(os.fsdecode(filename)))
            if os.path.commonpath((root, path)) == root:
                resolved = os.path.normcase(os.path.realpath(path))
                if os.path.commonpath((root, resolved)) == root:
                    return
        except ValueError:
            pass
        raise PermissionError("Document parser file access denied")

    sys.addaudithook(guard)


class Text:
    """Keep a cumulative UTF-8 budget, including separators, while parsing."""

    def __init__(self):
        self.parts = []
        self.size = 0

    def append(self, value):
        value = value.strip()
        if not value:
            return
        if "\x00" in value:
            raise Unsupported()
        self.size += len(value.encode("utf-8")) + bool(self.parts)
        if self.size > MAX_OUTPUT:
            raise LimitExceeded()
        self.parts.append(value)

    def output(self):
        return "\n".join(self.parts).encode("utf-8")


def qname(element):
    return element.tag.rsplit("}", 1)[-1]


def office_parts(archive):
    members = archive.infolist()
    if len(members) > MAX_ZIP_ENTRIES or sum(info.file_size for info in members) > MAX_ZIP_EXPANSION:
        raise LimitExceeded()
    names = set()
    for info in members:
        name = info.filename
        path = PurePosixPath(name)
        if (
            not name or name in names or path.is_absolute() or ".." in path.parts
            or "\\" in name or ":" in name or info.compress_type not in (ZIP_STORED, ZIP_DEFLATED)
        ):
            raise Unsupported()
        names.add(name)
        if info.flag_bits & 1:
            raise Encrypted()
        if name.lower().endswith((".xml", ".rels")):
            if info.file_size > MAX_XML:
                raise LimitExceeded()
            with archive.open(info) as member:
                raw = member.read(MAX_XML + 1)
            if len(raw) > MAX_XML:
                raise LimitExceeded()
            if b"\0" in raw or b"<!DOCTYPE" in raw or b"<!ENTITY" in raw:
                raise Unsupported()
    if "[Content_Types].xml" not in names:
        raise BadZipFile("Missing Office type metadata")
    return names


def document_paragraphs(tree, output):
    for paragraph in tree.iter():
        if qname(paragraph) != "p":
            continue
        text = []
        for element in paragraph.iter():
            kind = qname(element)
            if kind == "t" and element.text:
                text.append(element.text)
            elif kind in ("tab", "br"):
                text.append("\t" if kind == "tab" else "\n")
        output.append("".join(text))


def extract_docx(archive, names, output):
    document = "word/document.xml"
    if document not in names:
        raise BadZipFile("Missing Word document")
    roots = [document]
    roots.extend(sorted(name for name in names if re.fullmatch(
        r"word/(?:header[0-9]+|footer[0-9]+|footnotes|endnotes)\.xml", name
    )))
    for name in roots:
        document_paragraphs(ET.fromstring(archive.read(name)), output)


def extract_pptx(archive, names, output):
    presentation = "ppt/presentation.xml"
    definitions = "ppt/_rels/presentation.xml.rels"
    if not {presentation, definitions}.issubset(names):
        raise BadZipFile("Missing PowerPoint presentation")
    rels = {}
    for relation in ET.fromstring(archive.read(definitions)):
        if not relation.attrib.get("Type", "").endswith("/slide") or relation.attrib.get("TargetMode") == "External":
            continue
        target = relation.attrib.get("Target", "")
        if target.startswith("/ppt/"):
            name = target[1:]
        else:
            name = "ppt/" + target
        if not re.fullmatch(r"ppt/slides/slide[0-9]+\.xml", name):
            raise BadZipFile("Invalid PowerPoint slide path")
        rels[relation.attrib["Id"]] = name
    slides = [element for element in ET.fromstring(archive.read(presentation)).iter() if qname(element) == "sldId"]
    if len(slides) > MAX_PAGES:
        raise LimitExceeded()
    for index, slide in enumerate(slides, 1):
        relation = next(value for key, value in slide.attrib.items() if key.endswith("}id"))
        if rels.get(relation) not in names:
            raise BadZipFile("Missing PowerPoint slide")
        slide_text = Text()
        document_paragraphs(ET.fromstring(archive.read(rels[relation])), slide_text)
        if slide_text.parts:
            output.append(f"Slide {index}")
            output.append("\n".join(slide_text.parts))


def extract_xlsx(data, output):
    from openpyxl import load_workbook

    book = load_workbook(BytesIO(data), read_only=True, data_only=True, keep_links=False)
    try:
        worksheets = book.worksheets
        if len(worksheets) > MAX_SHEETS:
            raise LimitExceeded()
        for worksheet in worksheets:
            if worksheet.max_row is not None and worksheet.max_row > MAX_ROWS:
                raise LimitExceeded()
            if worksheet.max_column is not None and worksheet.max_column > MAX_COLUMNS:
                raise LimitExceeded()
            worksheet.reset_dimensions()  # The file's declared dimension can omit populated cells.
            written_header = False
            # Iterate real bounded XML rows rather than constructing a dense workbook.
            for index, row in enumerate(worksheet.iter_rows(values_only=True), start=1):
                if index > MAX_ROWS or len(row) > MAX_COLUMNS:
                    raise LimitExceeded()
                if not any(value is not None for value in row):
                    continue
                if not written_header:
                    output.append(f"Sheet: {worksheet.title}")
                    written_header = True
                output.append("\t".join("" if value is None else str(value) for value in row).rstrip("\t"))
    finally:
        book.close()


def extract_pdf(data, output):
    from pypdf import PdfReader, apply_configuration

    if not data.startswith(b"%PDF-"):
        raise BadZipFile("Missing PDF header")
    with apply_configuration(
        maximum_declared_stream_length=MAX_XML,
        zlib_maximum_output_length=MAX_XML,
        lzw_maximum_output_length=MAX_XML,
        run_length_maximum_output_length=MAX_XML,
        brotli_maximum_output_length=MAX_XML,
        stream_decoding_work_maximum_length=MAX_ZIP_EXPANSION,
        page_tree_maximum_entries=MAX_PAGES * 16,
        xform_maximum_invocations_per_extraction=256,
        jbig2dec_binary=None,
    ):
        reader = PdfReader(BytesIO(data), strict=True)
        if reader.is_encrypted:
            raise Encrypted()
        if len(reader.pages) > MAX_PAGES:
            raise LimitExceeded()
        for page in reader.pages:
            output.append(page.extract_text())


def parse(kind, data):
    if not data or len(data) > MAX_INPUT:
        raise LimitExceeded()
    if data.startswith(OLE_SIGNATURE) and kind in ("docx", "pptx", "xlsx"):
        raise Encrypted()
    output = Text()
    if kind == "pdf":
        extract_pdf(data, output)
    elif kind in ("docx", "pptx", "xlsx"):
        with ZipFile(BytesIO(data)) as archive:
            names = office_parts(archive)
            if kind == "docx":
                extract_docx(archive, names, output)
            elif kind == "pptx":
                extract_pptx(archive, names, output)
            elif "xl/workbook.xml" not in names:
                raise BadZipFile("Missing Excel workbook")
        if kind == "xlsx":
            extract_xlsx(data, output)
    else:
        raise Unsupported()
    return output.output()


def main():
    try:
        memory_guard = memory_limit()
        restrict_io()
    except (PermissionError, ImportError, OSError, ValueError):
        return 7
    try:
        value = parse(sys.argv[1], sys.stdin.buffer.read(MAX_INPUT + 1))
        if not value:
            return 6
        sys.stdout.buffer.write(value)
        return 0
    except (LimitExceeded, MemoryError):
        return 3
    except Encrypted:
        return 4
    except Unsupported:
        return 2
    except (ImportError, PermissionError):
        return 7
    except Exception:
        return 5
    finally:
        # Keep the Windows Job handle reachable through parsing; process exit closes it.
        _ = memory_guard


if __name__ == "__main__":
    raise SystemExit(main())
