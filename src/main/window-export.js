// Own the lifetime of one asynchronous export operation. Closing its
// window retires the caller's operation, not the underlying native work.
export async function runWindowExport(browser, produce, onSuccess, onError)
{
	if (browser.isDestroyed()) return;

	let closed = false;
	let retire;
	const retirement = new Promise(resolve => { retire = resolve; });
	const retired = Symbol('export window retired');
	const onClosed = () =>
	{
		closed = true;
		retire();
	};
	const isRetired = () => closed || browser.isDestroyed();

	const step = async operation =>
	{
		if (isRetired()) throw retired;
		const result = await Promise.race([operation(), retirement]);
		if (isRetired()) throw retired;
		return result;
	};

	const delay = async waitMs =>
	{
		let timer;
		try
		{
			await step(() => new Promise(resolve => { timer = setTimeout(resolve, waitMs); }));
		}
		finally
		{
			clearTimeout(timer);
		}
	};

	browser.once('closed', onClosed);
	let data;
	let failed = false;
	let failure;

	try
	{
		if (isRetired()) return;
		data = await produce({step, delay});
	}
	catch (error)
	{
		failed = true;
		failure = error;
	}
	finally
	{
		if (!closed) browser.removeListener('closed', onClosed);
		retire();
	}

	if (isRetired()) return;

	// Reporting failure is distinct from processing failure. Never turn
	// one attempted success report into a second, contradictory result.
	if (failed) await onError(failure);
	else await onSuccess(data);
}
