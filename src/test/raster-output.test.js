import assert from 'node:assert/strict';
import { test } from 'node:test';
import { EventEmitter } from 'node:events';
import { crc32, deflateSync, inflateSync } from 'node:zlib';
import { renderRasterOutput } from '../main/raster-output.js';
import { parseDrawioArgs } from '../main/args.js';

function pngChunk(name, data)
{
	const type = Buffer.from(name, 'ascii');
	const result = Buffer.alloc(data.length + 12);
	result.writeUInt32BE(data.length, 0);
	type.copy(result, 4);
	data.copy(result, 8);
	result.writeUInt32BE(crc32(Buffer.concat([type, data])), data.length + 8);
	return result;
}

const signature = Buffer.from('89504e470d0a1a0a', 'hex');
const header = Buffer.alloc(13);
header.writeUInt32BE(2, 0);
header.writeUInt32BE(2, 4);
header[8] = 8;
header[9] = 6;
const pixels = Buffer.from([
	0, 255, 0, 0, 255, 0, 255, 0, 255,
	0, 0, 0, 255, 255, 255, 255, 255, 255
]);
const inputPng = Buffer.concat([signature, pngChunk('IHDR', header),
	pngChunk('IDAT', deflateSync(pixels)), pngChunk('IEND', Buffer.alloc(0))]);

function inspectPng(bytes)
{
	assert.deepEqual(bytes.subarray(0, 8), signature);
	const chunks = [];
	let offset = 8;
	while (offset < bytes.length)
	{
		const size = bytes.readUInt32BE(offset);
		const type = bytes.subarray(offset + 4, offset + 8);
		const data = bytes.subarray(offset + 8, offset + 8 + size);
		assert.equal(bytes.readUInt32BE(offset + 8 + size),
			crc32(Buffer.concat([type, data])));
		chunks.push({name: type.toString('ascii'), data});
		offset += size + 12;
	}
	assert.equal(offset, bytes.length);
	return chunks;
}

function fixture(options = {})
{
	const calls = [];
	const successes = [];
	const errors = [];
	const image = {
		resize(bounds)
		{
			calls.push(['resize', bounds]);
			return this;
		},
		toPNG()
		{
			calls.push(['png']);
			return inputPng;
		},
		toJPEG(quality)
		{
			calls.push(['jpeg', quality]);
			// Encoder delegation fixture only; no claim of JPEG encoding.
			return Buffer.from('jpeg encoder result');
		}
	};
	const browser = Object.assign(new EventEmitter(), {
		destroyed: false,
		close() { this.destroyed = true; this.emit('closed'); },
		isDestroyed() { return this.destroyed; },
		setBounds(bounds) { calls.push(['bounds', {...bounds}]); },
		async capturePage() { calls.push(['capture']); return image; }
	});
	const settings = {
		bounds: {width: 20, height: 10},
		args: {format: 'png'},
		resolvedXml: null,
		base64encoded: false,
		waitMs: 0,
		log: console,
		...options
	};
	return {
		browser, image, calls, successes, errors, settings,
		run(onSuccess = data => successes.push(data), onError = error => errors.push(error))
		{
			return renderRasterOutput(browser, settings, onSuccess, onError);
		}
	};
}

test('ordinary PNG capture preserves output and requested width', async () =>
{
	const f = fixture({args: {format: 'png', w: 30}});
	await f.run();
	assert.deepEqual(f.calls, [['bounds', {width: 20, height: 10}],
		['capture'], ['resize', {width: 30, height: 15}], ['png']]);
	assert.deepEqual(f.successes, [inputPng]);
	assert.deepEqual(f.errors, []);
	assert.deepEqual(f.settings.bounds, {width: 20, height: 10});
});

test('JPEG keeps height precedence, quality and base64 output', async () =>
{
	const f = fixture({args: {format: 'jpeg', w: 30, h: 12, jpegQuality: 65},
		base64encoded: true});
	await f.run();
	assert.deepEqual(f.calls.slice(-2), [['resize', {width: 24, height: 12}], ['jpeg', 65]]);
	assert.deepEqual(f.successes, [Buffer.from('jpeg encoder result').toString('base64')]);
	assert.deepEqual(f.errors, []);
});

for (const [name, flags, expected] of [
	['explicit zero', ['--quality', '0'], 0],
	['omitted quality', [], 90],
	['unparseable quality', ['--quality', 'abc'], 90]
])
{
	test('JPEG CLI export preserves ' + name, async () =>
	{
		const {opts} = parseDrawioArgs(['node', 'drawio', ...flags]);
		const f = fixture({args: {format: 'jpeg', jpegQuality: opts.quality}});
		await f.run();
		assert.deepEqual(f.calls.at(-1), ['jpeg', expected]);
		assert.deepEqual(f.errors, []);
		assert.equal(f.successes.length, 1);
	});
}

test('PNG capture preserves pixels and embeds the resolved diagram', async () =>
{
	const xml = '<mxGraphModel><root><mxCell id="0"/><mxCell id="1" value="Caf\u00e9 \u03a9"/></root></mxGraphModel>';
	const f = fixture({args: {format: 'png', dpi: 300, embedXml: '1', xml: '<old/>'},
		resolvedXml: xml, base64encoded: true});
	await f.run();
	assert.equal(f.successes.length, 1);
	assert.deepEqual(f.errors, []);
	const chunks = inspectPng(Buffer.from(f.successes[0], 'base64'));
	const density = chunks.filter(c => c.name === 'pHYs');
	assert.equal(density.length, 1);
	assert.equal(density[0].data.readUInt32BE(0), 11811);
	assert.equal(density[0].data.readUInt32BE(4), 11811);
	const metadata = chunks.filter(c => c.name === 'zTXt');
	assert.equal(metadata.length, 1);
	const split = metadata[0].data.indexOf(0);
	assert.equal(metadata[0].data.subarray(0, split).toString(), 'mxGraphModel');
	assert.equal(metadata[0].data[split + 1], 0);
	assert.equal(decodeURIComponent(inflateSync(metadata[0].data.subarray(split + 2)).toString()), xml);
	assert.deepEqual(inflateSync(Buffer.concat(chunks.filter(c => c.name === 'IDAT').map(c => c.data))), pixels);
});

for (const [name, change] of [
	['synchronous bounds failure', (f, error) => { f.browser.setBounds = () => { throw error; }; }],
	['asynchronous bounds failure', (f, error) => { f.browser.setBounds = async () => { throw error; }; }],
	['synchronous capture failure', (f, error) => { f.browser.capturePage = () => { throw error; }; }],
	['rejected capture', (f, error) => { f.browser.capturePage = async () => { throw error; }; }],
	['resize failure', (f, error) => { f.image.resize = () => { throw error; }; }],
	['encoder failure', (f, error) => { f.image.toPNG = () => { throw error; }; }]
])
{
	test(name + ' reports one ordinary export error', async () =>
	{
		const f = fixture();
		const error = new Error(name);
		change(f, error);
		await f.run();
		assert.deepEqual(f.successes, []);
		assert.deepEqual(f.errors, [error]);
	});
}

test('already closed window performs no export work', async () =>
{
	const f = fixture();
	f.browser.close();
	await f.run();
	assert.deepEqual(f.calls, []);
	assert.deepEqual(f.successes, []);
	assert.deepEqual(f.errors, []);
});

test('closure during the settling interval does not start capture', async () =>
{
	const f = fixture();
	f.browser.setBounds = () => { f.browser.close(); };
	await f.run();
	assert.deepEqual(f.calls, []);
	assert.deepEqual(f.successes, []);
	assert.deepEqual(f.errors, []);
});

for (const reject of [false, true])
{
	test('closure during capture ignores late ' + (reject ? 'failure' : 'image'), async () =>
	{
		const f = fixture();
		let settle, started;
		const captureStarted = new Promise(resolve => { started = resolve; });
		f.browser.capturePage = () => new Promise((resolve, rejectCapture) =>
		{
			settle = reject ? () => rejectCapture(new Error('capture ended')) : () => resolve(f.image);
			started();
		});
		const result = f.run();
		await captureStarted;
		f.browser.close();
		settle();
		await result;
		assert.deepEqual(f.calls, [['bounds', {width: 20, height: 10}]]);
		assert.deepEqual(f.successes, []);
		assert.deepEqual(f.errors, []);
	});
}

test('a failure to report success is not reported as a second export result', async () =>
{
	const f = fixture();
	const failure = new Error('result receiver unavailable');
	await assert.rejects(f.run(() => { throw failure; }), error => error === failure);
	assert.deepEqual(f.errors, []);
});

test('a failure to report an error remains observable to the caller', async () =>
{
	const f = fixture();
	const failure = new Error('result receiver unavailable');
	f.browser.capturePage = async () => { throw new Error('capture failed'); };
	await assert.rejects(f.run(undefined, () => { throw failure; }), error => error === failure);
	assert.deepEqual(f.successes, []);
});


// Observe retirement on the next event-loop turn, not after the underlying
// operation eventually settles. The fixtures below always release their own
// pending operations, including when run against the old implementation.
const nextTurn = () => new Promise(resolve => setImmediate(resolve));

async function retiredPromptly(result)
{
	return Promise.race([result.then(() => true), nextTurn().then(() => false)]);
}

test('close retires a pending settling timer and clears its handle', async t =>
{
	const f = fixture({waitMs: 30000});
	const realSet = globalThis.setTimeout;
	const realClear = globalThis.clearTimeout;
	let started, callback, handle, cleared = false;
	const timerStarted = new Promise(resolve => { started = resolve; });

	t.mock.method(globalThis, 'setTimeout', (fn, ms, ...args) =>
	{
		const id = realSet(fn, ms, ...args);
		if (ms === f.settings.waitMs)
		{
			handle = id;
			callback = () => fn(...args);
			started();
		}
		return id;
	});
	t.mock.method(globalThis, 'clearTimeout', id =>
	{
		if (id === handle && handle != null) cleared = true;
		return realClear(id);
	});

	const result = f.run();
	try
	{
		await timerStarted;
		f.browser.close();
		assert.equal(await retiredPromptly(result), true, 'export still waiting for its settling timer');
		assert.equal(cleared, true, 'settling timer not cleared');
		assert.deepEqual(f.calls, [['bounds', {width: 20, height: 10}]]);
		assert.deepEqual(f.successes, []);
		assert.deepEqual(f.errors, []);
		assert.equal(f.browser.listenerCount('closed'), 0);
	}
	finally
	{
		// Make the baseline failure deterministic without leaving a real timer
		// active or waiting the entire 30-second fixture delay.
		if (handle != null && !cleared)
		{
			realClear(handle);
			callback();
		}
		await result;
	}
});

for (const phase of ['bounds', 'capture'])
{
	for (const reject of [false, true])
	{
		test('close retires pending ' + phase + ' before its late ' +
			(reject ? 'rejection' : 'resolution'), async () =>
		{
			const f = fixture();
			let started, settle;
			const operationStarted = new Promise(resolve => { started = resolve; });
			const operation = () => new Promise((resolve, rejectOperation) =>
			{
				settle = reject ? () => rejectOperation(new Error('ordinary operation ended')) :
					() => resolve(phase === 'capture' ? f.image : undefined);
				started();
			});
			if (phase === 'bounds') f.browser.setBounds = operation;
			else f.browser.capturePage = operation;

			const result = f.run();
			try
			{
				await operationStarted;
				f.browser.close();
				assert.equal(await retiredPromptly(result), true, 'export still waiting for ' + phase);
				assert.equal(f.browser.listenerCount('closed'), 0);
				assert.deepEqual(f.successes, []);
				assert.deepEqual(f.errors, []);
			}
			finally
			{
				settle();
				await result;
				await nextTurn();
			}

			assert.deepEqual(f.successes, []);
			assert.deepEqual(f.errors, []);
			assert.ok(!f.calls.some(call => ['capture', 'resize', 'png', 'jpeg'].includes(call[0])));
		});
	}
}

test('completion detaches only its own close listener before reporting a result', async () =>
{
	for (const fail of [false, true])
	{
		const f = fixture();
		const other = () => {};
		f.browser.on('closed', other);
		const failure = new Error('ordinary capture failed');
		if (fail) f.browser.capturePage = async () => { throw failure; };

		let called = 0;
		const report = result =>
		{
			called++;
			assert.deepEqual(f.browser.listeners('closed'), [other]);
			assert.equal(result, fail ? failure : inputPng);
		};
		await f.run(fail ? undefined : report, fail ? report : undefined);
		assert.equal(called, 1);
		assert.deepEqual(f.browser.listeners('closed'), [other]);
	}
});


test('close between a completed capture step and encoding avoids late processing', async () =>
{
	const f = fixture();
	let captured = false;
	let closeQueued = false;
	let encodedAfterClose = false;
	const resize = f.image.resize;
	f.image.resize = function(bounds)
	{
		encodedAfterClose = f.browser.destroyed;
		return resize.call(this, bounds);
	};
	f.browser.capturePage = async () =>
	{
		captured = true;
		return f.image;
	};
	f.browser.isDestroyed = function()
	{
		// Arrange closure in the microtask immediately after the live-window
		// check on the completed capture. This is an ordinary event-ordering
		// fixture; it does not claim that a native capture uses this timing.
		if (captured && !closeQueued)
		{
			closeQueued = true;
			queueMicrotask(() => this.close());
		}
		return this.destroyed;
	};
	await f.run();
	assert.equal(closeQueued, true);
	assert.equal(f.browser.destroyed, true);
	assert.equal(encodedAfterClose, false, 'encoding began after the window closed');
	assert.deepEqual(f.successes, []);
	assert.deepEqual(f.errors, []);
	assert.equal(f.browser.listenerCount('closed'), 0);
});


for (const [name, bounds, args, expected] of [
	['fractional height', {width: 3, height: 2}, {w: 7}, {width: 7, height: 5}],
	['fractional width with height precedence', {width: 3, height: 2}, {w: 99, h: 7}, {width: 11, height: 7}],
	['exact half-pixel height', {width: 20, height: 25}, {w: 102}, {width: 102, height: 128}],
	['exact half-pixel width with height precedence', {width: 25, height: 20}, {w: 99, h: 102}, {width: 128, height: 102}],
	['one pixel wide panoramic diagram', {width: 1000, height: 2}, {w: 1}, {width: 1, height: 1}],
	['one pixel tall portrait diagram', {width: 2, height: 1000}, {h: 1}, {width: 1, height: 1}],
	['unscaled integer bounds', {width: 31, height: 17}, {}, {width: 31, height: 17}]
])
{
	test('pixel geometry: ' + name, async () =>
	{
		const f = fixture({bounds, args: {format: 'png', ...args}});
		await f.run();
		assert.deepEqual(f.calls.slice(-2), [['resize', expected], ['png']]);
		assert.deepEqual(f.errors, []);
		assert.deepEqual(f.successes, [inputPng]);
	});
}

for (const format of ['png', 'jpeg'])
{
	test('pixel geometry: empty ' + format + ' encoding reports an error, not success', async () =>
	{
		const f = fixture({args: {format}});
		if (format === 'png') f.image.toPNG = () => Buffer.alloc(0);
		else f.image.toJPEG = () => Buffer.alloc(0);
		await f.run();
		assert.deepEqual(f.successes, []);
		assert.equal(f.errors.length, 1);
		assert.match(f.errors[0].message, /empty raster image/i);
	});
}
