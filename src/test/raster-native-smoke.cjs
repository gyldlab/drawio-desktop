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
	{format: 'png', width: 31, height: 17, expected: {width: 31, height: 17}},
	{format: 'png', width: 20, height: 25, w: 102, expected: {width: 102, height: 128}},
	{format: 'jpeg', width: 25, height: 20, w: 99, h: 102, expected: {width: 128, height: 102}},
	{format: 'jpeg', width: 96, height: 64, w: 72, jpegQuality: 0,
		expectedQuality: 0, expected: {width: 72, height: 48}},
	{format: 'jpeg', width: 96, height: 64, w: 72,
		expectedQuality: 90, expected: {width: 72, height: 48}},
	{format: 'jpeg', width: 96, height: 64, w: 72, jpegQuality: 90,
		expectedQuality: 90, expected: {width: 72, height: 48}}
];

function bitmap(width, height)
{
	// Opaque, nonuniform BGRA pixels exercise the actual JPEG encoder.
	const pixels = Buffer.alloc(width * height * 4);
	for (let y = 0; y < height; y++)
	{
		for (let x = 0; x < width; x++)
		{
			const i = (y * width + x) * 4;
			pixels[i] = (x * 31 + y * 17) % 256;
			pixels[i + 1] = (x * 7 + y * 43) % 256;
			pixels[i + 2] = (x * 53 + y * 11) % 256;
			pixels[i + 3] = 255;
		}
	}
	return pixels;
}

app.whenReady().then(async () =>
{
	const {renderRasterOutput} = await import('../main/raster-output.js');
	const results = [];
	for (const {format, width, height, w, h, jpegQuality, expectedQuality, expected} of cases)
	{
		const row = {format, width, height, w, h, jpegQuality, expectedQuality, expected};
		try
		{
			const bounds = {width, height};
			const image = nativeImage.createFromBitmap(bitmap(width, height), bounds);
			assert.deepEqual(image.getSize(), bounds);
			const browser = Object.assign(new EventEmitter(), {
				isDestroyed: () => false,
				setBounds: () => {},
				capturePage: async () => image
			});
			let output, failure;
			await renderRasterOutput(browser, {
				bounds, args: {format, w, h, jpegQuality}, waitMs: 0, log: console
			}, value => { output = value; }, error => { failure = error; });
			if (failure) throw failure;
			assert.ok(Buffer.isBuffer(output) && output.length > 0, 'nonempty encoded image');
			const decoded = nativeImage.createFromBuffer(output);
			assert.equal(decoded.isEmpty(), false);
			row.actual = decoded.getSize();
			assert.deepEqual(row.actual, expected);
			if (expectedQuality !== undefined)
			{
				// Use fixed expected geometry and both native quality references,
				// rather than reproducing the production quality-selection logic.
				const resized = image.resize(expected);
				assert.deepEqual(resized.getSize(), expected);
				const zero = resized.toJPEG(0);
				const ninety = resized.toJPEG(90);
				row.directZeroBytes = zero.length;
				row.directNinetyBytes = ninety.length;
				row.referencesDistinct = !zero.equals(ninety);
				assert.ok(zero.length > 0 && ninety.length > 0, 'nonempty native JPEG references');
				assert.ok(row.referencesDistinct, 'fixture distinguishes quality 0 from quality 90');
				row.matchesZero = output.equals(zero);
				row.matchesNinety = output.equals(ninety);
				assert.equal(row.matchesZero, expectedQuality === 0, 'matches direct toJPEG(0)');
				assert.equal(row.matchesNinety, expectedQuality === 90, 'matches direct toJPEG(90)');
			}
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
