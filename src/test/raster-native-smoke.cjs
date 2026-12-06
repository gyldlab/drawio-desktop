// Run with the installed Electron executable, not Node's test runner.
// Exercises actual NativeImage resize and encoders without a window, IPC or updater.
const {app, nativeImage} = require('electron');
const assert = require('node:assert/strict');
const {EventEmitter} = require('node:events');
const {writeFileSync} = require('node:fs');

const receipt = process.argv.find(arg => arg.startsWith('--receipt='));
if (!receipt) throw new Error('Pass --receipt=<path> for the native results');
const cases = [
	{format: 'png', width: 3, height: 2, w: 7, expected: {width: 7, height: 5}},
	{format: 'jpeg', width: 3, height: 2, h: 7, expected: {width: 11, height: 7}},
	{format: 'png', width: 1000, height: 2, w: 1, expected: {width: 1, height: 1}},
	{format: 'jpeg', width: 2, height: 1000, h: 1, expected: {width: 1, height: 1}},
	{format: 'png', width: 31, height: 17, expected: {width: 31, height: 17}}
];

app.whenReady().then(async () =>
{
	const {renderRasterOutput} = await import('../main/raster-output.js');
	const results = [];
	for (const {format, width, height, w, h, expected} of cases)
	{
		const row = {format, width, height, w, h, expected};
		try
		{
			const bounds = {width, height};
			const pixels = Buffer.alloc(width * height * 4, 255);
			const image = nativeImage.createFromBitmap(pixels, bounds);
			assert.deepEqual(image.getSize(), bounds);
			const browser = Object.assign(new EventEmitter(), {
				isDestroyed: () => false,
				setBounds: () => {},
				capturePage: async () => image
			});
			let output, failure;
			await renderRasterOutput(browser, {
				bounds, args: {format, w, h}, waitMs: 0, log: console
			}, value => { output = value; }, error => { failure = error; });
			if (failure) throw failure;
			assert.ok(Buffer.isBuffer(output) && output.length > 0, 'nonempty encoded image');
			const decoded = nativeImage.createFromBuffer(output);
			assert.equal(decoded.isEmpty(), false);
			row.actual = decoded.getSize();
			assert.deepEqual(row.actual, expected);
			row.pass = true;
		}
		catch (error)
		{
			row.pass = false;
			row.error = error.message;
		}
		results.push(row);
	}
	const passed = results.every(row => row.pass);
	writeFileSync(receipt.slice('--receipt='.length), JSON.stringify({
		electron: process.versions.electron, platform: process.platform, results, passed
	}, null, 2) + '\n');
	app.exit(passed ? 0 : 1);
}).catch(error =>
{
	writeFileSync(receipt.slice('--receipt='.length), JSON.stringify({error: error.message}));
	app.exit(2);
});
