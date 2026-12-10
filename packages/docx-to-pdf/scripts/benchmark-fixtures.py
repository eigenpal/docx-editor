# Copyright (c) 2026 Eigenpal, Inc. All rights reserved.
# Licensed under the EigenPal Pro Evaluation License 1.0 — see packages/docx-to-pdf/LICENSE.md.
# Production use requires a commercial agreement: licensing@eigenpal.com

"""Generate the performance fixtures from repository files. Run from the repository root."""

import argparse
import random
import re
import struct
import zlib
from pathlib import Path
from zipfile import ZIP_DEFLATED, ZipFile


def replace_document(source, output, transform, part="word/document.xml"):
    with ZipFile(source) as original, ZipFile(output, "x", ZIP_DEFLATED) as result:
        for name in original.namelist():
            data = original.read(name)
            if name == part:
                data = transform(data)
            result.writestr(name, data)


def mixed(document):
    # This fixture ends its 173rd table at a body block boundary.
    end = list(re.finditer(rb"</w:tbl>", document))[172].end()
    section = document.rindex(b"<w:sectPr>")
    return document[:end] + document[section:]


def prose(document):
    paths = sorted(Path("docs/site/content").rglob("*.mdx"))
    words = re.findall("[A-Za-z]{2,}", "".join(path.read_text() for path in paths))
    rng = random.Random(18)
    paragraphs = []
    for page in range(300):
        for index in range(5):
            text = " ".join(rng.choices(words, k=52))
            properties = (
                "<w:pPr><w:pageBreakBefore/></w:pPr>" if page and not index else ""
            )
            paragraphs.append(f"<w:p>{properties}<w:r><w:t>{text}</w:t></w:r></w:p>")
    return re.sub(
        rb"(<w:body>).*?(<w:sectPr\b)",
        lambda match: match[1] + "".join(paragraphs).encode() + match[2],
        document,
        flags=re.S,
    )


def grayscale_png(seed):
    def chunk(kind, data):
        length = struct.pack(">I", len(data))
        checksum = struct.pack(">I", zlib.crc32(kind + data))
        return length + kind + data + checksum

    rng = random.Random(seed)
    pixels = b"".join(b"\0" + rng.randbytes(128) for _ in range(128))
    header = struct.pack(">IIBBBBB", 128, 128, 8, 0, 0, 0, 0)
    return (
        b"\x89PNG\r\n\x1a\n"
        + chunk(b"IHDR", header)
        + chunk(b"IDAT", zlib.compress(pixels))
        + chunk(b"IEND", b"")
    )


def image_pages(source, output):
    with ZipFile(source) as original, ZipFile(output, "x", ZIP_DEFLATED) as result:
        document = original.read("word/document.xml")
        drawing = re.search(rb"<w:drawing>.*?</w:drawing>", document, re.S)[0]
        body = []
        relationships = []
        for page in range(300):
            target = f"media/bench{page}.png"
            rid = f"rIdPic{page}"
            picture = re.sub(rb'r:embed="[^"]+"', f'r:embed="{rid}"'.encode(), drawing)
            picture = re.sub(
                rb'wp:docPr id="[0-9]+', f'wp:docPr id="{page + 1}'.encode(), picture
            )
            properties = b"<w:pPr><w:pageBreakBefore/></w:pPr>" if page else b""
            body.append(b"<w:p>" + properties + b"<w:r>" + picture + b"</w:r></w:p>")
            relationships.append(
                (
                    f'<Relationship Id="{rid}" '
                    'Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/image" '
                    f'Target="{target}"/>'
                ).encode()
            )
            result.writestr("word/" + target, grayscale_png(page))
        for name in original.namelist():
            data = original.read(name)
            if name == "word/document.xml":
                data = re.sub(
                    rb"(<w:body>).*?(<w:sectPr\b)",
                    lambda m: m[1] + b"".join(body) + m[2],
                    data,
                    flags=re.S,
                )
            if name == "word/_rels/document.xml.rels":
                data = data.replace(
                    b"</Relationships>", b"".join(relationships) + b"</Relationships>"
                )
            if name == "[Content_Types].xml" and b'Extension="png"' not in data:
                data = data.replace(
                    b"</Types>",
                    b'<Default Extension="png" ContentType="image/png"/></Types>',
                )
            result.writestr(name, data)


def table_control(document, use_table):
    blocks = []
    for page in range(150):
        page_break = "<w:pageBreakBefore/>" if page else ""
        blocks.append(
            f"<w:p><w:pPr>{page_break}</w:pPr><w:r><w:t>Report {page + 1}</w:t></w:r></w:p>"
        )
        paragraphs = [
            f"<w:p><w:r><w:t>Line {row + 1} for report {page + 1}. "
            f"Item count {(row + page) % 31}.</w:t></w:r></w:p>"
            for row in range(20)
        ]
        if use_table:
            blocks.append(
                '<w:tbl><w:tblPr><w:tblW w:w="7000" w:type="dxa"/>'
                '<w:tblLayout w:type="fixed"/></w:tblPr>'
                '<w:tblGrid><w:gridCol w:w="7000"/></w:tblGrid>'
            )
            for paragraph in paragraphs:
                blocks.append(
                    '<w:tr><w:tc><w:tcPr><w:tcW w:w="7000" w:type="dxa"/></w:tcPr>'
                    + paragraph
                    + "</w:tc></w:tr>"
                )
            blocks.append("</w:tbl>")
        else:
            blocks.extend(paragraphs)
    return re.sub(
        rb"(<w:body>).*?(<w:sectPr\b)",
        lambda match: match[1] + "".join(blocks).encode() + match[2],
        document,
        flags=re.S,
    )


WML = "http://schemas.openxmlformats.org/wordprocessingml/2006/main"
PACKAGE = "http://schemas.openxmlformats.org/package/2006"
OFFICE = "http://schemas.openxmlformats.org/officeDocument/2006/relationships"
NOTE_WORDS = (
    "contract party clause liability hereby agreement term notice shall section payment "
    "obligation breach remedy court law schedule annex period written consent"
).split()


def footnote_pages(output, paragraphs, every):
    """One section of prose with a footnote on every `every`th paragraph."""
    rng = random.Random(7)

    def sentence(length):
        return " ".join(rng.choice(NOTE_WORDS) for _ in range(length)).capitalize() + "."

    body, notes = [], []
    for index in range(paragraphs):
        text = " ".join(sentence(rng.randint(8, 16)) for _ in range(rng.randint(2, 5)))
        reference = ""
        if index % every == every - 1:
            note = len(notes) + 2
            reference = (
                '<w:r><w:rPr><w:vertAlign w:val="superscript"/></w:rPr>'
                f'<w:footnoteReference w:id="{note}"/></w:r>'
            )
            notes.append(
                f'<w:footnote w:id="{note}"><w:p><w:r><w:rPr><w:vertAlign w:val="superscript"/>'
                '</w:rPr><w:footnoteRef/></w:r>'
                f'<w:r><w:t xml:space="preserve"> {sentence(14)}</w:t></w:r></w:p></w:footnote>'
            )
        body.append(
            '<w:p><w:pPr><w:spacing w:after="160"/></w:pPr>'
            f"<w:r><w:t>{text}</w:t></w:r>{reference}</w:p>"
        )
    separators = "".join(
        f'<w:footnote w:type="{kind}" w:id="{note}"><w:p><w:r><w:{kind}/></w:r></w:p></w:footnote>'
        for note, kind in enumerate(["separator", "continuationSeparator"])
    )
    parts = {
        "[Content_Types].xml": f'<Types xmlns="{PACKAGE}/content-types">'
        '<Default Extension="rels" ContentType="application/vnd.openxmlformats-package.relationships+xml"/>'
        '<Override PartName="/word/document.xml" ContentType="application/vnd.openxmlformats-officedocument.wordprocessingml.document.main+xml"/>'
        '<Override PartName="/word/footnotes.xml" ContentType="application/vnd.openxmlformats-officedocument.wordprocessingml.footnotes+xml"/>'
        "</Types>",
        "_rels/.rels": f'<Relationships xmlns="{PACKAGE}/relationships">'
        f'<Relationship Id="rId1" Type="{OFFICE}/officeDocument" Target="word/document.xml"/>'
        "</Relationships>",
        "word/_rels/document.xml.rels": f'<Relationships xmlns="{PACKAGE}/relationships">'
        f'<Relationship Id="rId1" Type="{OFFICE}/footnotes" Target="footnotes.xml"/>'
        "</Relationships>",
        "word/document.xml": f'<w:document xmlns:w="{WML}"><w:body>{"".join(body)}'
        '<w:sectPr><w:pgSz w:w="12240" w:h="15840"/>'
        '<w:pgMar w:top="1440" w:right="1440" w:bottom="1440" w:left="1440" '
        'w:header="720" w:footer="720" w:gutter="0"/></w:sectPr></w:body></w:document>',
        "word/footnotes.xml": f'<w:footnotes xmlns:w="{WML}">{separators}{"".join(notes)}</w:footnotes>',
    }
    with ZipFile(output, "x", ZIP_DEFLATED) as result:
        for name, xml in parts.items():
            result.writestr(name, xml)


def diagnostic_fixtures(fixtures, target):
    # This fixture has one page-sized anchored picture and one inline header picture.
    replace_document(
        fixtures / "synthetic-long-proposal.docx",
        target / "proposal-without-background.docx",
        lambda xml: re.sub(
            rb"<w:drawing><wp:anchor\b.*?</wp:anchor></w:drawing>", b"", xml, flags=re.S
        ),
        "word/header1.xml",
    )
    full = fixtures / "typing-perf-521pp.docx"
    patterns = {
        "without-footnotes": rb"<w:footnoteReference\b[^>]*/>",
        "without-endnotes": rb"<w:endnoteReference\b[^>]*/>",
        "without-notes": rb"<w:(?:footnoteReference|endnoteReference)\b[^>]*/>",
        "without-leaders": rb' w:leader="[^"]*"',
    }
    for name, pattern in patterns.items():
        replace_document(
            full,
            target / f"{name}.docx",
            lambda xml, pat=pattern: re.sub(pat, b"", xml),
        )
    for name, use_table in [("matched-paragraphs", False), ("matched-tables", True)]:
        replace_document(
            fixtures / "empty.docx",
            target / f"{name}.docx",
            lambda xml, enabled=use_table: table_control(xml, enabled),
        )


if __name__ == "__main__":
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("directory", type=Path)
    parser.add_argument(
        "--diagnostics",
        action="store_true",
        help="Also generate paired feature controls",
    )
    args = parser.parse_args()
    target = args.directory
    target.mkdir(parents=True, exist_ok=True)
    fixtures = Path("e2e/fixtures")
    replace_document(fixtures / "typing-perf-521pp.docx", target / "mixed.docx", mixed)
    replace_document(fixtures / "empty.docx", target / "unique.docx", prose)
    image_pages(fixtures / "example-with-image.docx", target / "pictures.docx")
    footnote_pages(target / "footnotes-455pp.docx", 3600, 12)
    footnote_pages(target / "footnotes-905pp.docx", 7200, 12)
    if args.diagnostics:
        diagnostic_fixtures(fixtures, target)
