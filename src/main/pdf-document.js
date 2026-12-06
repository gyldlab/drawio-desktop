import {PDFDocument, PDFHexString, PDFName} from '@cantoo/pdf-lib';
import zlib from 'node:zlib';
import { runWindowExport } from './window-export.js';

function addDiagramAnnotations(pdfDoc, annots, log)
{
	if (annots == null || !Array.isArray(annots) || annots.length == 0)
	{
		return;
	}

	try
	{
		const context = pdfDoc.context;
		const pages = pdfDoc.getPages();
		let acroForm = null;
		let emptyAp = null;

		for (let i = 0; i < annots.length; i++)
		{
			const t = annots[i];

			if (t == null || !(t.page >= 1) || t.page > pages.length ||
				!isFinite(t.x) || !isFinite(t.y) || !(t.w > 0) || !(t.h > 0) ||
				!(t.pw > 0) || !(t.ph > 0) || typeof t.tip !== 'string' || t.tip == '')
			{
				continue;
			}

			const page = pages[t.page - 1];
			const pageH = page.getHeight();
			const pageW = page.getWidth();
			const sx = pageW / t.pw;
			const sy = pageH / t.ph;
			// Keep the existing text limit without splitting a surrogate pair.
			const maxTipLength = 4096;
			const end = t.tip.codePointAt(maxTipLength - 1) > 0xffff ? maxTipLength - 1 : maxTipLength;
			const text = PDFHexString.fromText(t.tip.substring(0, end));

			if (t.type == 'note')
			{
				// Sticky note with the standard viewer icon centered on the
				// bottom left corner of the cell (NoZoom | NoRotate | Print)
				const half = Math.min(8, pageW / 2, pageH / 2);
				const ix = Math.max(half, Math.min(pageW - half, t.x * sx));
				const iy = Math.max(half, Math.min(pageH - half, pageH - (t.y + t.h) * sy));

				const note = context.obj({
					Type: 'Annot',
					Subtype: 'Text',
					Rect: [ix - half, iy - half, ix + half, iy + half],
					Contents: text,
					Name: 'Comment',
					F: 28,
					C: [1, 0.85, 0.3],
					P: page.ref
				});
				const noteRef = context.register(note);

				// Keep the popup on the page. Prefer the right of the note,
				// then the left; reduce its size only for a small page.
				const popupW = Math.min(180, pageW);
				const popupH = Math.min(110, pageH);
				const px = ix + 12 + popupW <= pageW ? ix + 12 : Math.max(0, ix - 12 - popupW);
				const py = Math.max(0, Math.min(pageH - popupH, iy - 90));
				const popup = context.obj({
					Type: 'Annot',
					Subtype: 'Popup',
					Rect: [px, py, px + popupW, py + popupH],
					Parent: noteRef,
					Open: false
				});
				const popupRef = context.register(popup);
				note.set(PDFName.of('Popup'), popupRef);

				page.node.addAnnot(noteRef);
				page.node.addAnnot(popupRef);
			}
			else
			{
				if (emptyAp == null)
				{
					// Shared empty appearance stream so viewers render nothing
					// for the widgets without complaining about a missing
					// appearance
					emptyAp = context.register(context.stream('', {
						Type: 'XObject', Subtype: 'Form', FormType: 1, BBox: [0, 0, 1, 1]
					}));
				}

				const widget = context.obj({
					Type: 'Annot',
					Subtype: 'Widget',
					FT: 'Btn',
					// Pushbutton (bit 17) + read-only (bit 1): no value, no focus
					Ff: 65537,
					T: PDFHexString.fromText('tooltip.' + i),
					TU: text,
					F: 4,
					Rect: [t.x * sx, pageH - (t.y + t.h) * sy,
						(t.x + t.w) * sx, pageH - t.y * sy],
					P: page.ref,
					AP: { N: emptyAp }
				});

				const widgetRef = context.register(widget);
				page.node.addAnnot(widgetRef);

				if (acroForm == null)
				{
					acroForm = pdfDoc.catalog.getOrCreateAcroForm();
				}

				acroForm.addField(widgetRef);
			}
		}
	}
	catch (e)
	{
		log.error('Failed to add PDF annotations:', e);
	}
}

async function mergePdfs(pdfFiles, xml, annots, log)
{
	// Only ever called with a single PDF since the per-page render loop was
	// removed with [jgraph/drawio-desktop#2170]. Older releases merged the
	// parts here with the XML as a file attachment, a format readPdfXml
	// retains support for importing

	// Converts to PDF 1.7 with compression
	const pdfDoc = await PDFDocument.load(pdfFiles[0]);
	pdfDoc.setCreator('diagrams.net');

	// KNOWN: Attachments produce smaller files but break
	// internal links in pdf-lib so using Subject for now
	if (xml != null)
	{
		pdfDoc.setSubject(encodeURIComponent(xml).
			replace(/\(/g, "\\(").replace(/\)/g, "\\)"));
	}

	addDiagramAnnotations(pdfDoc, annots, log);

	// Forces /ObjStm so the hex-encoded Subject is reachable by the PDF
	// importer [jgraph/drawio-desktop#2394]
	const pdfBytes = await pdfDoc.save({ useObjectStreams: true });

	return Buffer.from(pdfBytes);
}

// Finalize the existing single-document print result without re-rendering
// pages or changing the XML/annotation representation.
export function renderPdfOutput(browser, contents, options, onSuccess, onError)
{
	const {pdfOptions, xml, annots, log} = options;

	return runWindowExport(browser, async ({step}) =>
	{
		const data = await step(() => contents.printToPDF(pdfOptions));
		return step(() => mergePdfs([data], xml, annots, log));
	}, onSuccess, onError);
}

export function readPdfXml(buffer)
{
	var f = buffer.toString('binary');
	var result = null;

	// Extracts Subject or Embedded file attachment from PDF 1.7
	if (f.substring(0, 8) == '%PDF-1.7')
	{
		// Checks all occurrences as the first may be the /EmbeddedFiles
		// name tree entry in the document catalog rather than the
		// /Type /EmbeddedFile stream object with the attached diagram
		var blockStart = f.indexOf('EmbeddedFile');

		while (blockStart > -1)
		{
			var streamStart = f.indexOf('stream', blockStart) + 9;
			var fileInfo = f.substring(blockStart, streamStart);

			if (fileInfo.indexOf('application#2Fvnd.jgraph.mxfile') > 0)
			{
				var streamEnd = f.indexOf('endstream', streamStart - 1);

				try
				{
					return zlib.inflateRawSync(
						Buffer.from(f.substring(streamStart, streamEnd), 'binary')).toString();
				}
				catch (e)
				{
					// Continue to next occurrence or extraction method
				}
			}

			blockStart = f.indexOf('EmbeddedFile', blockStart + 1);
		}

		var last = f.indexOf('/ObjStm');

		while (last > 0)
		{
			var streamStart = f.indexOf('stream', last) + 9;
			var streamEnd = f.indexOf('endstream', streamStart - 1);

			try
			{
				var text = zlib.inflateRawSync(
					Buffer.from(f.substring(streamStart, streamEnd), 'binary')).toString();
				var subj = text.indexOf('/Subject <');

				if (subj > 0)
				{
					var temp = text.substring(subj + 14, text.indexOf('>', subj));

					if (temp != null)
					{
						// Convert hex to ASCII
						var str = [];

						for (var n = 0; n < temp.length; n += 2)
						{
							var code = temp.substr(n, 2);

							if (code != '00')
							{
								str.push(String.fromCharCode(parseInt(code, 16)));
							}
						}

						result = str.join('');
					}

					break;
				}
			}
			catch (e)
			{
				// Continue to next object stream
			}

			last = f.indexOf('/ObjStm', last + 1);
		}
	}

	// Extracts subject from PDF 1.4
	if (result == null && f.substring(0, 8) == '%PDF-1.4')
	{
		var check = '/Subject (%3Cmxfile';
		var curline = '';
		var checked = 0;
		var pos = 0;
		var obj = [];
		var buf = null;

		while (pos < f.length)
		{
			var b = f.charCodeAt(pos);
			pos += 1;

			if (b != 10)
			{
				curline += String.fromCharCode(b);
			}

			if (b == check.charCodeAt(checked))
			{
				checked++;
			}
			else
			{
				checked = 0;
			}

			if (checked == check.length)
			{
				var end = f.indexOf('%3C%2Fmxfile%3E', pos) + 15;
				pos -= 9;

				if (end > pos)
				{
					result = f.substring(pos, end);
					break;
				}
			}

			if (b == 10)
			{
				if (curline == 'endobj')
				{
					buf = null;
				}
				else if (curline.substring(curline.length - 3, curline.length) == 'obj' ||
					curline == 'xref' || curline == 'trailer')
				{
					buf = [];
					obj[curline.split(' ')[0]] = buf;
				}
				else if (buf != null)
				{
					buf.push(curline);
				}

				curline = '';
			}
		}

		// Extract XML via references
		if (result == null && obj != null)
		{
			var trailer = obj['trailer'];

			if (trailer != null)
			{
				var arr = /.* \/Info (\d+) (\d+) R/g.exec(trailer.join('\n'));

				if (arr != null && arr.length > 0)
				{
					var info = obj[arr[1]];

					if (info != null)
					{
						arr = /.* \/Subject (\d+) (\d+) R/g.exec(info.join('\n'));

						if (arr != null && arr.length > 0)
						{
							var subj = obj[arr[1]];

							if (subj != null)
							{
								subj = subj.join('\n');
								result = subj.substring(1, subj.length - 1);
							}
						}
					}
				}
			}
		}
	}

	if (result != null)
	{
		result = decodeURIComponent(result.
			replace(/\\\(/g, "(").
			replace(/\\\)/g, ")"));
	}

	return result;
}
