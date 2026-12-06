import { writePngWithText } from './png-output.js';
import { runWindowExport } from './window-export.js';

// Complete an ordinary image export after the existing render settling delay.
export function renderRasterOutput(browser, options, onSuccess, onError)
{
	const {bounds, args, resolvedXml, base64encoded, waitMs, log} = options;

	return runWindowExport(browser, async ({step, delay}) =>
	{
		await step(() => browser.setBounds(bounds));
		await delay(waitMs);
		let img = await step(() => browser.capturePage());

		// Re-check retirement before starting synchronous encoding.
		return step(() =>
		{
			// Height takes precedence over width, as in the existing export path.
			let width = bounds.width;
			let height = bounds.height;

			// Multiply before dividing so exact half-pixel results round correctly.
			if (args.h)
			{
				width = width * args.h / height;
				height = Number(args.h);
			}
			else if (args.w)
			{
				height = height * args.w / width;
				width = Number(args.w);
			}

			// NativeImage uses whole pixels. A positive scaled dimension must not
			// round down to zero for a very narrow or very wide diagram.
			const toPixels = value => value > 0 ? Math.max(1, Math.round(value)) : value;
			img = img.resize({width: toPixels(width), height: toPixels(height)});
			// Zero is a valid JPEG quality; use the default only for other falsy values.
			const jpegQuality = args.jpegQuality === 0 ? 0 : (args.jpegQuality || 90);
			let data = args.format == 'png' ? img.toPNG() : img.toJPEG(jpegQuality);
			if (data.length === 0)
			{
				throw new Error('Empty raster image returned by encoder');
			}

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

			return data;
		});
	}, onSuccess, onError);
}
