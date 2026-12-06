import assert from 'node:assert/strict';
import { EventEmitter } from 'node:events';
import { test } from 'node:test';
import ProgressBar from '../main/progress-bar.js';

class WindowFixture extends EventEmitter
{
	constructor(options)
	{
		super();
		this.options = options;
		this.destroyed = false;
		this.shown = false;
		this.scripts = [];
		this.webContents = new EventEmitter();
		this.webContents.executeJavaScript = js =>
		{
			this.scripts.push(js);
			return Promise.resolve();
		};
	}

	setMenu() {}
	loadURL() { return Promise.resolve(); }
	show() { this.shown = true; }
	isDestroyed() { return this.destroyed; }

	destroy()
	{
		assert.equal(this.destroyed, false);
		this.destroyed = true;
		this.emit('closed');
	}
}

test('closing before load releases queued presentation updates', () =>
{
	const bar = new ProgressBar({initialValue: 10}, WindowFixture);
	bar.value = 30;
	bar.detail = 'Working';
	assert.ok(bar._pending.length > 0);
	bar.close();
	assert.equal(bar._window, null);
	assert.equal(bar._pending.length, 0);
	assert.equal(bar._ready, false);
});

test('aborted observers see finalized state and can close again', () =>
{
	const bar = new ProgressBar({initialValue: 20}, WindowFixture);
	let aborted = 0;
	bar.on('aborted', value =>
	{
		aborted++;
		assert.equal(value, 20);
		assert.equal(bar._window, null);
		bar.close();
	});
	bar.close();
	bar.close();
	assert.equal(aborted, 1);
});

test('late load and progress events after close do not revive the UI', () =>
{
	const bar = new ProgressBar({initialValue: 20}, WindowFixture);
	const window = bar._window;
	let ready = 0, progress = 0, completed = 0;
	bar.on('ready', () => ready++);
	bar.on('progress', () => progress++);
	bar.on('completed', () => completed++);
	bar.close();
	window.emit('ready-to-show');
	window.webContents.emit('did-finish-load');
	bar.detail = 'late';
	bar.value = 100;
	assert.equal(ready, 0);
	assert.equal(progress, 0);
	assert.equal(completed, 0);
	assert.equal(window.shown, false);
	assert.equal(window.scripts.length, 0);
	assert.equal(bar._pending.length, 0);
});

test('the latest progress received before load is rendered in order', () =>
{
	const bar = new ProgressBar({initialValue: 10}, WindowFixture);
	const window = bar._window;
	bar.value = 20;
	bar.detail = '20%';
	bar.value = 75;
	bar.detail = '75%';
	window.webContents.emit('did-finish-load');
	assert.equal(bar.value, 75);
	assert.equal(bar.detail, '75%');
	assert.equal(bar._pending.length, 0);
	assert.equal(window.scripts.length, 4);
	assert.ok(window.scripts[2].includes('75%'));
	assert.ok(window.scripts[3].includes('75%'));
	bar.close();
});

test('completed windows do not report an abort during cleanup', () =>
{
	const bar = new ProgressBar({}, WindowFixture);
	let aborted = 0;
	bar.on('aborted', () => aborted++);
	bar.value = 100;
	assert.equal(bar.isCompleted(), true);
	bar.close();
	assert.equal(aborted, 0);
	assert.equal(bar._window, null);
});

test('a load failure closes the progress display and reports its error', async (t) =>
{
	class FailingWindow extends WindowFixture
	{
		loadURL() { return Promise.reject(new Error('ordinary load failure')); }
	}
	const error = t.mock.method(console, 'error', () => {});
	const bar = new ProgressBar({}, FailingWindow);
	let aborted = 0;
	bar.on('aborted', () => aborted++);
	const window = bar._window;
	await new Promise(resolve => setImmediate(resolve));
	assert.equal(error.mock.callCount(), 1);
	assert.equal(window.destroyed, true);
	assert.equal(bar._window, null);
	assert.equal(bar._pending.length, 0);
	assert.equal(aborted, 1);
});

test('window closed event releases state without calling close', () =>
{
	const bar = new ProgressBar({}, WindowFixture);
	let aborted = 0;
	bar.on('aborted', () => aborted++);
	const window = bar._window;
	window.webContents.emit('did-finish-load');
	window.destroy();
	bar.close();
	assert.equal(bar._ready, false);
	assert.equal(bar._window, null);
	assert.equal(aborted, 1);
});

test('a rejected load after intentional closure does not report another failure', async (t) =>
{
	let rejectLoad;
	class DelayedWindow extends WindowFixture
	{
		loadURL() { return new Promise((resolve, reject) => { rejectLoad = reject; }); }
	}
	const error = t.mock.method(console, 'error', () => {});
	const bar = new ProgressBar({}, DelayedWindow);
	let aborted = 0;
	bar.on('aborted', () => aborted++);
	bar.close();
	rejectLoad(new Error('load cancelled by close'));
	await new Promise(resolve => setImmediate(resolve));
	assert.equal(error.mock.callCount(), 0);
	assert.equal(aborted, 1);
	assert.equal(bar._window, null);
});

test('delayed closed notification does not repeat finalized cleanup', () =>
{
	class DelayedClosedWindow extends WindowFixture
	{
		destroy()
		{
			assert.equal(this.destroyed, false);
			this.destroyed = true;
		}
	}
	const bar = new ProgressBar({}, DelayedClosedWindow);
	const window = bar._window;
	let aborted = 0;
	bar.on('aborted', () => aborted++);
	bar.detail = 'Pending';
	bar.close();
	assert.equal(bar._window, null);
	assert.equal(bar._pending.length, 0);
	assert.equal(aborted, 1);
	window.emit('closed');
	assert.equal(aborted, 1);
});
