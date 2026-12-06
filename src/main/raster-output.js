import { writePngWithText } from './png-output.js';

// Complete an ordinary image export after the existing render settling delay.
// Keep rendering/encoding failures separate from failures to report the result.
export async function renderRasterOutput(browser, options, onSuccess, onError)
{
	const {bounds, args, resolvedXml, base64encoded, waitMs, log} = options;

	if (browser.isDestroyed()) return;

	let closed = false;
	let timer;
	let retire;
	const retirement = new Promise(resolve => { retire = resolve; });
	const onClosed = () =>
	{
		closed = true;
		retire();
	};
	const isRetired = () => closed || browser.isDestroyed();

	// Observe actual window retirement as well as operation settlement. A
	// pending native operation may still finish later; its result is ignored.
	browser.once('closed', onClosed);

	let data;
	let failed = false;
	let failure;

	try
	{
		if (isRetired()) return;

		await Promise.race([browser.setBounds(bounds), retirement]);
		if (isRetired()) return;

		await Promise.race([
			new Promise(resolve => { timer = setTimeout(resolve, waitMs); }),
			retirement
		]);
		if (isRetired()) return;

		let img = await Promise.race([browser.capturePage(), retirement]);
		if (isRetired()) return;

		// Height takes precedence over width, as in the existing export path.
		let scale = 1;

		if (args.h)
		{
			scale = args.h / bounds.height;
		}
		else if (args.w)
		{
			scale = args.w / bounds.width;
		}

		img = img.resize({width: bounds.width * scale, height: bounds.height * scale});
		data = args.format == 'png' ? img.toPNG() : img.toJPEG(args.jpegQuality || 90);

		if (args.dpi != null && args.format == 'png')
		{
			data = writePngWithText(data, 'dpi', args.dpi, false, false, log);
		}

		const embedSource = resolvedXml != null ? resolvedXml : args.xml;

		if (args.embedXml == '1' && args.format == 'png' && embedSource != null)
		{
			data = writePngWithText(data, 'mxGraphModel', embedSource, true, base64encoded, log);
		}
		else if (base64encoded)
		{
			data = data.toString('base64');
		}
	}
	catch (error)
	{
		failed = true;
		failure = error;
	}
	finally
	{
		clearTimeout(timer);
		if (!closed) browser.removeListener('closed', onClosed);
		// Release the completed races on every exit, even without a close.
		retire();
	}

	if (isRetired()) return;

	// Reporting failures must not trigger a second, contradictory result.
	if (failed) await onError(failure);
	else await onSuccess(data);
}
