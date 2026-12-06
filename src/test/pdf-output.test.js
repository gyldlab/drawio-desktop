import assert from 'node:assert/strict';
import { test } from 'node:test';
import { EventEmitter } from 'node:events';
import { PDFDocument, PDFName, decodePDFRawStream, rgb } from '@cantoo/pdf-lib';
import { renderPdfOutput, readPdfXml } from '../main/pdf-document.js';

const xml = '<mxfile><diagram name="Page (one)"><mxGraphModel><root>' +
	'<mxCell id="0"/><mxCell id="1" parent="0"/>' +
	'<mxCell id="2" value="Caf\u00e9 \u03a9 (50%)" vertex="1" parent="1"/>' +
	'</root></mxGraphModel></diagram></mxfile>';
const annotations = [
	{page: 1, type: 'note', x: 10, y: 20, w: 40, h: 30, pw: 612, ph: 792, tip: 'Note: Caf\u00e9'},
	{page: 2, type: 'tooltip', x: 15, y: 25, w: 35, h: 45, pw: 400, ph: 500, tip: 'Tooltip \u03a9'}
];
const doc = await PDFDocument.create();
doc.addPage([612, 792]).drawRectangle({x: 30, y: 40, width: 80, height: 60, color: rgb(0.2, 0.5, 0.7)});
doc.addPage([400, 500]).drawRectangle({x: 12, y: 20, width: 50, height: 30, color: rgb(0.7, 0.3, 0.1)});
const input = Buffer.from(await doc.save({useObjectStreams: true}));

function fixture(overrides = {})
{
	const browser = Object.assign(new EventEmitter(), {
		destroyed: false,
		isDestroyed() { return this.destroyed; },
		close() { this.destroyed = true; this.emit('closed'); }
	});
	const calls = [];
	const successes = [];
	const errors = [];
	const options = {pdfOptions: {printBackground: true}, xml, annots: annotations, log: console, ...overrides};
	const contents = {
		async printToPDF(settings)
		{
			calls.push(settings);
			return input;
		}
	};
	return {
		browser, contents, calls, successes, errors, options,
		run(onSuccess = data => successes.push(data), onError = error => errors.push(error))
		{
			return renderPdfOutput(browser, contents, options, onSuccess, onError);
		}
	};
}

function deferred()
{
	let resolve, reject;
	const promise = new Promise((a, b) => { resolve = a; reject = b; });
	return {promise, resolve, reject};
}

const nextTurn = () => new Promise(resolve => setImmediate(resolve));
const retiredPromptly = result => Promise.race([result.then(() => true), nextTurn().then(() => false)]);

test('PDF output preserves whole-document page sizes, annotations and embedded diagram', async () =>
{
	const f = fixture();
	const unrelated = () => {};
	f.browser.on('closed', unrelated);
	await f.run(data =>
	{
		assert.deepEqual(f.browser.listeners('closed'), [unrelated]);
		f.successes.push(data);
	});
	assert.deepEqual(f.calls, [f.options.pdfOptions]);
	assert.deepEqual(f.errors, []);
	assert.equal(f.successes.length, 1);
	const output = await PDFDocument.load(f.successes[0]);
	assert.equal(output.getCreator(), 'diagrams.net');
	assert.equal(output.getPageCount(), 2);
	assert.equal(readPdfXml(f.successes[0]), xml);
	assert.deepEqual(output.getPages().map(p => [p.getWidth(), p.getHeight()]), [[612, 792], [400, 500]]);
	assert.equal(decodeURIComponent(output.getSubject().replace(/\\\(/g, '(').replace(/\\\)/g, ')')), xml);
	const pages = output.getPages();
	const groups = pages.map(page => Array.from({length: page.node.Annots().size()},
		(_, i) => output.context.lookup(page.node.Annots().get(i))));
	assert.deepEqual(groups.map(group => group.map(a => a.get(PDFName.of('Subtype')).toString())),
		[['/Text', '/Popup'], ['/Widget']]);
	assert.equal(groups[0][0].get(PDFName.of('Contents')).decodeText(), annotations[0].tip);
	assert.equal(groups[1][0].get(PDFName.of('TU')).decodeText(), annotations[1].tip);
});

test('PDF note rectangles stay on their pages at opposite corners', async () =>
{
	const annots = [
		{page: 2, type: 'note', x: 790, y: 4, w: 10, h: 8, pw: 800, ph: 1000, tip: 'Review: Café 日本語 😀'},
		{page: 1, type: 'note', x: 0, y: 782, w: 20, h: 10, pw: 612, ph: 792, tip: 'Corner: Ω'},
		{page: 1, type: 'tooltip', x: 15, y: 25, w: 35, h: 45, pw: 306, ph: 396, tip: 'Tooltip: 日本語 😀'},
		annotations[0]
	];
	const f = fixture({annots});
	await f.run();
	assert.deepEqual(f.errors, []);
	assert.equal(f.successes.length, 1);
	const output = await PDFDocument.load(f.successes[0]);
	const pages = output.getPages();
	assert.deepEqual(pages.map(p => [p.getWidth(), p.getHeight()]), [[612, 792], [400, 500]]);
	const groups = pages.map(page => Array.from({length: page.node.Annots().size()},
		(_, i) => output.context.lookup(page.node.Annots().get(i))));
	assert.deepEqual(groups.map(group => group.map(a => a.get(PDFName.of('Subtype')).toString())),
		[['/Text', '/Popup', '/Widget', '/Text', '/Popup'], ['/Text', '/Popup']]);
	const rectangles = groups.map(group => group.map(a =>
	{
		const rect = a.get(PDFName.of('Rect'));
		return Array.from({length: rect.size()}, (_, i) => rect.get(i).asNumber());
	}));
	assert.deepEqual(rectangles, [
		[[0, 0, 16, 16], [20, 0, 200, 110], [30, 652, 100, 742], [2, 734, 18, 750], [22, 652, 202, 762]],
		[[384, 484, 400, 500], [200, 390, 380, 500]]
	]);
	assert.equal(groups[0][0].get(PDFName.of('Contents')).decodeText(), annots[1].tip);
	assert.equal(groups[0][2].get(PDFName.of('TU')).decodeText(), annots[2].tip);
	assert.equal(groups[1][0].get(PDFName.of('Contents')).decodeText(), annots[0].tip);
	// Compare with the generated print fixture itself, not another export.
	const drawingStreams = document => document.getPages().map(page =>
	{
		const contents = page.node.Contents();
		return Array.from({length: contents.size()}, (_, i) =>
			Buffer.from(decodePDFRawStream(document.context.lookup(contents.get(i))).decode()));
	});
	const originalStreams = drawingStreams(await PDFDocument.load(input));
	assert.deepEqual(originalStreams.map(streams => streams.length), [1, 1]);
	assert.ok(originalStreams.every(([stream]) => stream.length > 0));
	assert.notDeepEqual(originalStreams[0], originalStreams[1]);
	// Allow only the library's paired graphics-state wrapper streams.
	drawingStreams(output).forEach((streams, i) =>
	{
		if (streams[0]?.equals(Buffer.from('q\n')) && streams.at(-1)?.equals(Buffer.from('Q\n')))
		{
			streams = streams.slice(1, -1);
		}
		assert.deepEqual(streams, originalStreams[i], 'drawing content on page ' + (i + 1));
	});
});

test('PDF notes fit a compact diagram page', async () =>
{
	const compact = await PDFDocument.create();
	compact.addPage([12, 10]).drawRectangle({x: 10, y: 8, width: 2, height: 2, color: rgb(0.2, 0.5, 0.7)});
	const f = fixture({annots: [
		{page: 1, type: 'note', x: 10, y: 0, w: 2, h: 2, pw: 12, ph: 10, tip: 'Compact diagram'}
	]});
	f.contents.printToPDF = async () => compact.save();
	await f.run();
	assert.deepEqual(f.errors, []);
	assert.equal(f.successes.length, 1);
	const output = await PDFDocument.load(f.successes[0]);
	assert.equal(output.getPageCount(), 1);
	const page = output.getPage(0);
	assert.deepEqual([page.getWidth(), page.getHeight()], [12, 10]);
	const rects = Array.from({length: page.node.Annots().size()}, (_, i) =>
	{
		const rect = output.context.lookup(page.node.Annots().get(i)).get(PDFName.of('Rect'));
		return Array.from({length: rect.size()}, (_, j) => rect.get(j).asNumber());
	});
	assert.deepEqual(rects, [[2, 0, 12, 10], [0, 0, 12, 10]]);
});

test('PDF annotations preserve complete Unicode characters at the text length limit', async () =>
{
	const prefix = 'A'.repeat(4095);
	const fitting = 'B'.repeat(4094) + '😀';
	const f = fixture({annots: [
		{...annotations[0], tip: prefix + '😀'},
		{...annotations[1], tip: fitting + 'C'},
		{...annotations[1], tip: 'D'.repeat(4097)}
	]});
	await f.run();
	assert.deepEqual(f.errors, []);
	assert.equal(f.successes.length, 1);
	const output = await PDFDocument.load(f.successes[0]);
	const text = (page, index, key) =>
	{
		const ref = output.getPage(page).node.Annots().get(index);
		return output.context.lookup(ref).get(PDFName.of(key)).decodeText();
	};
	assert.equal(text(0, 0, 'Contents'), prefix);
	assert.equal(text(1, 0, 'TU'), fitting);
	assert.equal(text(1, 1, 'TU'), 'D'.repeat(4096));
});

test('PDF output without diagram embedding or annotations keeps the pages', async () =>
{
	const f = fixture({xml: null, annots: []});
	await f.run();
	assert.deepEqual(f.errors, []);
	const output = await PDFDocument.load(f.successes[0]);
	assert.equal(output.getPageCount(), 2);
	assert.equal(output.getSubject(), undefined);
	assert.equal(readPdfXml(f.successes[0]), null);
	assert.deepEqual(output.getPages().map(p => p.node.Annots()?.size() ?? 0), [0, 0]);
});

for (const sync of [false, true])
{
	test((sync ? 'synchronous' : 'asynchronous') + ' print failure reports exactly one error', async () =>
	{
		const f = fixture();
		const error = new Error('ordinary print failure');
		f.contents.printToPDF = sync ? () => { throw error; } : async () => { throw error; };
		await f.run();
		assert.deepEqual(f.successes, []);
		assert.deepEqual(f.errors, [error]);
		assert.equal(f.browser.listenerCount('closed'), 0);
	});
}

test('PDF finalization failure reports exactly one error', async t =>
{
	const f = fixture();
	const error = new Error('ordinary PDF finalization failure');
	t.mock.method(PDFDocument, 'load', async () => { throw error; });
	await f.run();
	assert.deepEqual(f.successes, []);
	assert.deepEqual(f.errors, [error]);
	assert.equal(f.browser.listenerCount('closed'), 0);
});

test('closed window does not start printing', async () =>
{
	const f = fixture();
	f.browser.close();
	await f.run();
	assert.deepEqual(f.calls, []);
	assert.deepEqual(f.successes, []);
	assert.deepEqual(f.errors, []);
});

for (const reject of [false, true])
{
	test('closure during PDF printing ignores late ' + (reject ? 'rejection' : 'output'), async t =>
	{
		const f = fixture();
		const pending = deferred();
		let loads = 0;
		const load = PDFDocument.load;
		t.mock.method(PDFDocument, 'load', (...args) =>
		{
			loads++;
			return load.apply(PDFDocument, args);
		});
		f.contents.printToPDF = () => pending.promise;
		const result = f.run();
		try
		{
			f.browser.close();
			assert.equal(await retiredPromptly(result), true);
			assert.equal(f.browser.listenerCount('closed'), 0);
		}
		finally
		{
			if (reject) pending.reject(new Error('late print failure'));
			else pending.resolve(input);
			await result;
			await nextTurn();
		}
		assert.equal(loads, 0, 'closed print must not start finalization');
		assert.deepEqual(f.successes, []);
		assert.deepEqual(f.errors, []);
	});
}

test('closure during PDF finalization retires the helper before finalization settles', async t =>
{
	const f = fixture();
	const pending = deferred();
	const started = deferred();
	t.mock.method(PDFDocument, 'load', () =>
	{
		started.resolve();
		return pending.promise;
	});
	const result = f.run();
	try
	{
		await started.promise;
		f.browser.close();
		assert.equal(await retiredPromptly(result), true);
		assert.equal(f.browser.listenerCount('closed'), 0);
	}
	finally
	{
		pending.reject(new Error('late PDF finalization failure'));
		await result;
		await nextTurn();
	}
	assert.deepEqual(f.successes, []);
	assert.deepEqual(f.errors, []);
});

test('success reporting failure does not trigger a contradictory error report', async () =>
{
	const f = fixture();
	const failure = new Error('result receiver unavailable');
	let reports = 0;
	await assert.rejects(f.run(() => { reports++; throw failure; }), error => error === failure);
	assert.equal(reports, 1);
	assert.deepEqual(f.errors, []);
	assert.equal(f.browser.listenerCount('closed'), 0);
});

test('error reporting failure remains observable without a second result', async () =>
{
	const f = fixture();
	const failure = new Error('result receiver unavailable');
	f.contents.printToPDF = async () => { throw new Error('print failed'); };
	let reports = 0;
	await assert.rejects(f.run(undefined, () => { reports++; throw failure; }), error => error === failure);
	assert.equal(reports, 1);
	assert.deepEqual(f.successes, []);
	assert.equal(f.browser.listenerCount('closed'), 0);
});
