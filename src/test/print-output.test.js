import assert from 'node:assert/strict';
import { test } from 'node:test';
import { EventEmitter } from 'node:events';
import { renderPrintOutput } from '../main/print-output.js';

const nextTurn = () => new Promise(resolve => setImmediate(resolve));

function fixture()
{
	const calls = [];
	const successes = [];
	const errors = [];
	const printerErrors = [];
	const browser = Object.assign(new EventEmitter(), {
		destroyed: false,
		isDestroyed() { return this.destroyed; },
		close() { this.destroyed = true; this.emit('closed'); }
	});
	const options = {printBackground: true};
	const contents = {
		print(settings, callback) { calls.push({settings, callback}); }
	};
	return {
		browser, options, contents, calls, successes, errors, printerErrors,
		run(onSuccess = data => successes.push(data),
			onError = error => errors.push(error),
			onPrinterError = error => printerErrors.push(error))
		{
			return renderPrintOutput(browser, contents, options, onSuccess, onError, onPrinterError);
		}
	};
}

function assertRetired(f)
{
	assert.deepEqual(f.successes, []);
	assert.deepEqual(f.errors, []);
	assert.deepEqual(f.printerErrors, []);
	assert.equal(f.browser.listenerCount('closed'), 0);
}

test('live successful print retains options and completes once', async () =>
{
	const f = fixture();
	const other = () => {};
	f.browser.on('closed', other);
	const result = f.run();
	assert.equal(f.calls.length, 1);
	assert.equal(f.calls[0].settings, f.options);
	f.calls[0].callback(true);
	f.calls[0].callback(false, 'Late printer failure');
	await result;
	assert.deepEqual(f.successes, [{}]);
	assert.deepEqual(f.errors, []);
	assert.deepEqual(f.printerErrors, []);
	assert.deepEqual(f.browser.listeners('closed'), [other]);
});

for (const errorType of ['Print job canceled', 'Printer unavailable'])
{
	test('live printer callback retains completion convention: ' + errorType, async () =>
	{
		const f = fixture();
		const result = f.run();
		f.calls[0].callback(false, errorType);
		await result;
		assert.deepEqual(f.successes, [{}]);
		assert.deepEqual(f.errors, []);
		assert.deepEqual(f.printerErrors, errorType == 'Print job canceled' ? [] : [errorType]);
		assert.equal(f.browser.listenerCount('closed'), 0);
	});
}

for (const fallbackSuccess of [true, false])
{
	test('invalid settings retries once and accepts only one fallback result: ' + fallbackSuccess, async () =>
	{
		const f = fixture();
		const result = f.run();
		f.calls[0].callback(false, 'Invalid printer settings');
		f.calls[0].callback(false, 'Invalid printer settings');
		await nextTurn();
		assert.equal(f.calls.length, 2);
		assert.deepEqual(f.calls[1].settings, {});
		f.calls[1].callback(fallbackSuccess, fallbackSuccess ? undefined : 'Invalid printer settings');
		f.calls[1].callback(true);
		await result;
		assert.equal(f.calls.length, 2);
		assert.deepEqual(f.successes, [{}]);
		assert.deepEqual(f.errors, []);
		assert.deepEqual(f.printerErrors, fallbackSuccess ? [] : ['Invalid printer settings']);
		assert.equal(f.browser.listenerCount('closed'), 0);
	});
}

test('closed window does not start the printer dialog', async () =>
{
	const f = fixture();
	f.browser.close();
	await f.run();
	assert.equal(f.calls.length, 0);
	assertRetired(f);
});

for (const outcome of [[true], [false, 'Invalid printer settings'], [false, 'Printer unavailable']])
{
	test('close during initial print ignores late callback: ' + (outcome[1] ?? 'success'), async () =>
	{
		const f = fixture();
		const result = f.run();
		f.browser.close();
		try
		{
			assert.equal(await Promise.race([result.then(() => true), nextTurn().then(() => false)]), true);
			assertRetired(f);
		}
		finally
		{
			f.calls[0].callback(...outcome);
			await result;
			await nextTurn();
		}
		assert.equal(f.calls.length, 1);
		assertRetired(f);
	});
}

test('closure between initial completion and fallback prevents retry', async () =>
{
	const f = fixture();
	const result = f.run();
	f.calls[0].callback(false, 'Invalid printer settings');
	f.browser.close();
	await result;
	assert.equal(f.calls.length, 1);
	assertRetired(f);
});

for (const outcome of [[true], [false, 'Printer unavailable']])
{
	test('close during fallback ignores late callback: ' + (outcome[1] ?? 'success'), async () =>
	{
		const f = fixture();
		const result = f.run();
		f.calls[0].callback(false, 'Invalid printer settings');
		await nextTurn();
		assert.equal(f.calls.length, 2);
		f.browser.close();
		try
		{
			assert.equal(await Promise.race([result.then(() => true), nextTurn().then(() => false)]), true);
			assertRetired(f);
		}
		finally
		{
			f.calls[1].callback(...outcome);
			await result;
			await nextTurn();
		}
		assertRetired(f);
	});
}

for (const fallback of [false, true])
{
	test('synchronous printer invocation failure reports one error: fallback=' + fallback, async () =>
	{
		const f = fixture();
		const error = new Error('ordinary print invocation failed');
		const print = f.contents.print;
		f.contents.print = (settings, callback) =>
		{
			if (!fallback || f.calls.length > 0) throw error;
			return print(settings, callback);
		};
		const result = f.run();
		if (fallback) f.calls[0].callback(false, 'Invalid printer settings');
		await result;
		assert.deepEqual(f.successes, []);
		assert.deepEqual(f.errors, [error]);
		assert.deepEqual(f.printerErrors, []);
		assert.equal(f.browser.listenerCount('closed'), 0);
	});
}

test('success receiver failure does not attempt another result or error dialog', async () =>
{
	const f = fixture();
	const error = new Error('ordinary receiver unavailable');
	let reports = 0;
	const result = f.run(() => { reports++; throw error; });
	f.calls[0].callback(false, 'Printer unavailable');
	await assert.rejects(result, value => value === error);
	assert.equal(reports, 1);
	assert.deepEqual(f.errors, []);
	assert.deepEqual(f.printerErrors, []);
	assert.equal(f.browser.listenerCount('closed'), 0);
});

test('error dialog failure does not emit a second export result', async () =>
{
	const f = fixture();
	const error = new Error('ordinary dialog unavailable');
	let dialogs = 0;
	const result = f.run(undefined, undefined, () => { dialogs++; return Promise.reject(error); });
	f.calls[0].callback(false, 'Printer unavailable');
	await assert.rejects(result, value => value === error);
	assert.deepEqual(f.successes, [{}]);
	assert.deepEqual(f.errors, []);
	assert.equal(dialogs, 1);
	assert.equal(f.browser.listenerCount('closed'), 0);
});


test('printer reporting preserves synchronous reply and dialog order', async () =>
{
	const f = fixture();
	const order = [];
	const result = f.run(() =>
	{
		order.push('reply');
		queueMicrotask(() => { order.push('close'); f.browser.close(); });
	}, undefined, () => order.push('dialog'));
	f.calls[0].callback(false, 'Printer unavailable');
	await result;
	assert.deepEqual(order, ['reply', 'dialog', 'close']);
});

test('closure while asynchronous reporting is pending suppresses the later dialog', async () =>
{
	const f = fixture();
	let started, finish;
	const reporting = new Promise(resolve => { started = resolve; });
	const result = f.run(() => new Promise(resolve =>
	{
		finish = resolve;
		started();
	}));
	f.calls[0].callback(false, 'Printer unavailable');
	await reporting;
	f.browser.close();
	finish();
	await result;
	assert.deepEqual(f.printerErrors, []);
	assert.deepEqual(f.errors, []);
});

test('a synchronous completion that closes the transient print window still reports the printer failure', async () =>
{
	const f = fixture();
	const result = f.run(data =>
	{
		f.successes.push(data);
		f.browser.close();
	});
	f.calls[0].callback(false, 'Printer unavailable');
	await result;
	assert.deepEqual(f.successes, [{}]);
	assert.deepEqual(f.printerErrors, ['Printer unavailable']);
	assert.deepEqual(f.errors, []);
});

test('asynchronous completion rejection remains observable without another notification', async () =>
{
	const f = fixture();
	const error = new Error('ordinary asynchronous receiver failed');
	const result = f.run(() => Promise.reject(error));
	f.calls[0].callback(false, 'Printer unavailable');
	await assert.rejects(result, value => value === error);
	assert.deepEqual(f.printerErrors, []);
	assert.deepEqual(f.errors, []);
});
