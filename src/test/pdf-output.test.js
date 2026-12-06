import assert from 'node:assert/strict';
import { test } from 'node:test';
import { EventEmitter } from 'node:events';
import { PDFDocument, PDFName, rgb } from '@cantoo/pdf-lib';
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
