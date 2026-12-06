// Check the development Node baseline before installing dependencies.
// This is a tooling prerequisite, not application runtime qualification.
const fs = require('node:fs');
const path = require('node:path');

function readContract(root)
{
    const read = (name) => fs.readFileSync(path.join(root, name), 'utf8');
    // Match version sync's support for Windows UTF-8 metadata with a BOM.
    const readJson = (name) => JSON.parse(read(name).replace(/^\uFEFF/, ''));
    const manifest = readJson('package.json');
    const lock = readJson('package-lock.json');
    return {
        engine: manifest.engines?.node,
        lockEngine: lock.packages?.['']?.engines?.node,
        selector: read('.nvmrc').trim()
    };
}

// This existing development preflight is for the standalone Node toolchain.
// Bun and Electron expose compatibility version fields, not that toolchain.
function standaloneNodeVersion(versions)
{
    if (versions.bun != null || versions.electron != null)
    {
        throw new Error('The Node build preflight requires standalone Node.js; compatibility runtimes do not qualify');
    }
    return versions.node;
}

function checkNodeContract(contract, version)
{
    // Only the major-version minimum form used by this project is supported.
    const minimum = /^>=([1-9]\d*)\.0\.0$/.exec(contract.engine ?? '');
    if (!minimum || contract.lockEngine !== contract.engine ||
        contract.selector !== minimum[1])
    {
        throw new Error('Node contract mismatch: align package.json, package-lock.json and .nvmrc');
    }

    const actual = /^(\d+)\.(\d+)\.(\d+)$/.exec(version);
    if (!actual || Number(actual[1]) < Number(minimum[1]))
    {
        throw new Error('Node ' + version + ' does not meet ' + contract.engine +
            '; use Node ' + contract.selector);
    }

    return {version, baseline: contract.selector, matchesBaseline: actual[1] === contract.selector};
}

if (require.main === module)
{
    try
    {
        const result = checkNodeContract(readContract(path.resolve(__dirname, '..')), standaloneNodeVersion(process.versions));
        console.log('Node ' + result.version + ' meets the declared minimum; build baseline is Node ' + result.baseline);
        if (!result.matchesBaseline)
        {
            console.warn('Use the baseline major for a reproducible build.');
        }
    }
    catch (error)
    {
        console.error(error.message);
        process.exitCode = 1;
    }
}

module.exports = {readContract, checkNodeContract, standaloneNodeVersion};
