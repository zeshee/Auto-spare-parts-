(() => {
  const xmlEscape = value => String(value ?? '')
    .split('')
    .filter((_, index, chars) => {
      const code = chars[index].charCodeAt(0);
      if (code >= 0xD800 && code <= 0xDBFF) return index + 1 < chars.length && chars[index + 1].charCodeAt(0) >= 0xDC00 && chars[index + 1].charCodeAt(0) <= 0xDFFF;
      if (code >= 0xDC00 && code <= 0xDFFF) return index > 0 && chars[index - 1].charCodeAt(0) >= 0xD800 && chars[index - 1].charCodeAt(0) <= 0xDBFF;
      return code === 0x9 || code === 0xA || code === 0xD || (code >= 0x20 && code <= 0xD7FF) || (code >= 0xE000 && code <= 0xFFFD);
    })
    .join('')
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&apos;');

  const cell = value => {
    let type = 'String';
    if (typeof value === 'number' && Number.isFinite(value)) type = 'Number';
    else if (typeof value === 'boolean') {
      type = 'Boolean';
      value = value ? 1 : 0;
    } else if (value instanceof Date) value = value.toISOString();
    else if (value && typeof value === 'object') value = JSON.stringify(value);
    return `<Cell><Data ss:Type="${type}">${xmlEscape(value)}</Data></Cell>`;
  };

  const excelXml = (rows, keys = Object.keys(Array.isArray(rows) ? rows[0] || {} : {})) => {
    if (!Array.isArray(rows) || !Array.isArray(keys)) throw new TypeError('Spreadsheet rows and columns must be arrays');
    const header = `<Row ss:StyleID="Header">${keys.map(cell).join('')}</Row>`;
    const data = rows.map(row => `<Row>${keys.map(key => cell(row[key])).join('')}</Row>`).join('');
    return `<?xml version="1.0" encoding="UTF-8"?><?mso-application progid="Excel.Sheet"?>
<Workbook xmlns="urn:schemas-microsoft-com:office:spreadsheet" xmlns:o="urn:schemas-microsoft-com:office:office" xmlns:x="urn:schemas-microsoft-com:office:excel" xmlns:ss="urn:schemas-microsoft-com:office:spreadsheet">
  <Styles><Style ss:ID="Header"><Font ss:Bold="1"/></Style></Styles>
  <Worksheet ss:Name="Report"><Table>${header}${data}</Table></Worksheet>
</Workbook>`;
  };

  if (typeof module === 'object' && module.exports) module.exports = { excelXml };
  if (typeof window !== 'undefined') window.excelXml = excelXml;
})();
