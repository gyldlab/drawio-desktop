import { writePngWithText } from './png-output.js';

// Complete an ordinary image export after the existing render settling delay.
// Keep rendering/encoding failures separate from failures to report the result.
export async function renderRasterOutput(browser, options, onSuccess, onError)
{
	const {bounds, args, resolvedXml, base64encoded, waitMs, log} = options;

	if (browser.isDestroyed()) return;

	let data;

	try
	{
		await browser.setBounds(bounds);
		await new Promise(resolve => setTimeout(resolve, waitMs));

		// The CLI timeout can close the export window before or during capture.
		if (browser.isDestroyed()) return;

		let img = await browser.capturePage();

		if (browser.isDestroyed()) return;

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
		if (!browser.isDestroyed()) await onError(error);
		return;
	}

	if (!browser.isDestroyed()) await onSuccess(data);
}
