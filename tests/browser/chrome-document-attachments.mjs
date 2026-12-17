import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { existsSync } from 'node:fs';
import { createRequire } from 'node:module';
import { resolve } from 'node:path';
import { test } from 'node:test';
import { build } from 'esbuild';

const root = resolve(import.meta.dirname, '../..');
const pythonExecutable = resolve(process.env.CHROME_DOCUMENT_TEST_PYTHON ?? resolve(root, 'build/runtimes/python-win/python.exe'));
const parserPath = resolve(root, 'resources/python/chrome-document-parser.py');
const hasPython = existsSync(pythonExecutable);
const compiled = { exports: {} };
const bundled = await build({
  entryPoints: [resolve(root, 'src/main/chrome/document-attachments.ts')],
  platform: 'node', format: 'cjs', bundle: true, write: false, packages: 'external',
});
new Function('require', 'module', 'exports', bundled.outputFiles[0].text)(createRequire(import.meta.url), compiled, compiled.exports);
const { extractChromeDocuments } = compiled.exports;

const fixtureSource = String.raw`
from base64 import b64encode
from io import BytesIO
import json
from zipfile import ZIP_DEFLATED, ZipFile
from openpyxl import Workbook
from pypdf import PdfWriter
from pypdf.generic import DecodedStreamObject, DictionaryObject, NameObject

def office(parts):
    archive = BytesIO()
    with ZipFile(archive, 'w', ZIP_DEFLATED) as zipfile:
        zipfile.writestr('[Content_Types].xml', '<Types/>')
        for name, xml in parts.items():
            zipfile.writestr(name, xml)
    return archive.getvalue()

word = office({'word/document.xml': '<w:document xmlns:w="urn:word"><w:p><w:r><w:t>Word attachment readable</w:t></w:r></w:p></w:document>'})
slides = office({
    'ppt/presentation.xml': '<p:presentation xmlns:p="urn:slides" xmlns:r="urn:relationship"><p:sldIdLst><p:sldId r:id="s1"/></p:sldIdLst></p:presentation>',
    'ppt/_rels/presentation.xml.rels': '<Relationships><Relationship Id="s1" Type="urn:relationship/slide" Target="slides/slide1.xml"/></Relationships>',
    'ppt/slides/slide1.xml': '<p:sld xmlns:p="urn:slides" xmlns:a="urn:drawing"><a:p><a:r><a:t>PowerPoint attachment readable</a:t></a:r></a:p></p:sld>',
})
workbook = Workbook()
workbook.active.title = 'Project Plan'
workbook.active.append(['Excel attachment readable', 42])
sheet = BytesIO()
workbook.save(sheet)

writer = PdfWriter()
page = writer.add_blank_page(300, 300)
font = DictionaryObject({NameObject('/Type'): NameObject('/Font'), NameObject('/Subtype'): NameObject('/Type1'), NameObject('/BaseFont'): NameObject('/Helvetica')})
page[NameObject('/Resources')] = DictionaryObject({NameObject('/Font'): DictionaryObject({NameObject('/F1'): writer._add_object(font)})})
stream = DecodedStreamObject()
stream.set_data(b'BT /F1 12 Tf 20 100 Td (PDF attachment readable) Tj ET')
page[NameObject('/Contents')] = writer._add_object(stream)
pdf = BytesIO()
writer.write(pdf)
password_pdf = BytesIO()
writer.encrypt('fixture password')
writer.write(password_pdf)

bad_xml = office({'word/document.xml': '<!DOCTYPE a [<!ENTITY e "untrusted">]><a>&e;</a>'})
big_xml = office({'word/document.xml': 'a' * (8 * 1024 * 1024 + 1)})
print(json.dumps({name: b64encode(data).decode() for name, data in {
    'Word.docx': word, 'Slides.pptx': slides, 'Sheet.xlsx': sheet.getvalue(), 'Printed.pdf': pdf.getvalue(),
    'Locked.pdf': password_pdf.getvalue(), 'Entity.docx': bad_xml, 'Expanded.docx': big_xml,
}.items()}))
`;

test('bundled offline extraction returns actual text under original document names and rejects unsafe files',
  { skip: hasPython ? false : 'Prepare the bundled Python runtime or set CHROME_DOCUMENT_TEST_PYTHON', timeout: 20_000 }, async () => {
    const fixture = spawnSync(pythonExecutable, ['-I', '-B', '-c', fixtureSource], {
      encoding: 'utf8', windowsHide: true, timeout: 8_000,
    });
    assert.equal(fixture.status, 0, fixture.stderr || fixture.error?.message);
    const data = JSON.parse(fixture.stdout);
    const document = name => ({ name, mimeType: 'application/octet-stream', bytes: Buffer.from(data[name], 'base64') });
    const environment = { pythonExecutable, parserPath };

    const names = ['Word.docx', 'Slides.pptx', 'Sheet.xlsx', 'Printed.pdf'];
    const uploads = await extractChromeDocuments(names.map(document), environment);
    assert.deepEqual(uploads, [
      { name: names[0], mediaType: 'text/plain', data: 'Word attachment readable' },
      { name: names[1], mediaType: 'text/plain', data: 'Slide 1\nPowerPoint attachment readable' },
      { name: names[2], mediaType: 'text/plain', data: 'Sheet: Project Plan\nExcel attachment readable\t42' },
      { name: names[3], mediaType: 'text/plain', data: 'PDF attachment readable' },
    ]);

    await assert.rejects(extractChromeDocuments([document('Locked.pdf')], environment), /Encrypted documents/);
    await assert.rejects(extractChromeDocuments([document('Entity.docx')], environment), /unsupported/);
    await assert.rejects(extractChromeDocuments([document('Expanded.docx')], environment), /exceeds the extraction limit/);
    await assert.rejects(extractChromeDocuments([{ ...document('Printed.pdf'), name: 'Incorrect.docx' }], environment), /malformed/);
  });
