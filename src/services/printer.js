const { spawn } = require('node:child_process');

const LIST_PRINTERS_SCRIPT = [
  "$ErrorActionPreference = 'Stop'",
  "[Console]::OutputEncoding = [System.Text.UTF8Encoding]::new($false)",
  "$names = @(Get-Printer | Where-Object { $_.Name } | Select-Object -ExpandProperty Name)",
  "ConvertTo-Json -InputObject $names -Compress"
].join('; ');

const PRINT_DOCUMENT_SCRIPT = String.raw`
$ErrorActionPreference = 'Stop'
[Console]::InputEncoding = [System.Text.UTF8Encoding]::new($false)
[Console]::OutputEncoding = [System.Text.UTF8Encoding]::new($false)
$payload = [Console]::In.ReadToEnd() | ConvertFrom-Json
$printerName = [string]$payload.printerName
if (-not (Get-Printer -Name $printerName -ErrorAction SilentlyContinue)) { throw 'Selected printer is not installed' }
Add-Type -AssemblyName System.Drawing
$document = [System.Drawing.Printing.PrintDocument]::new()
$document.PrinterSettings.PrinterName = $printerName
if (-not $document.PrinterSettings.IsValid) { throw 'Selected printer is unavailable' }
$script:printData = $payload
$script:pageIndex = 0
$script:itemsPerPage = 18
$script:pageCount = [Math]::Max(1, [Math]::Ceiling($payload.invoice.items.Count / $script:itemsPerPage))
$document.add_PrintPage({
  param($sender, $eventArgs)
  $graphics = $eventArgs.Graphics
  $regular = [System.Drawing.Font]::new('Arial', 10)
  $bold = [System.Drawing.Font]::new('Arial', 12, [System.Drawing.FontStyle]::Bold)
  $title = [System.Drawing.Font]::new('Arial', 18, [System.Drawing.FontStyle]::Bold)
  $brush = [System.Drawing.Brushes]::Black
  $x = $eventArgs.MarginBounds.Left
  $y = $eventArgs.MarginBounds.Top
  $graphics.DrawString([string]$script:printData.company.name, $title, $brush, $x, $y)
  $y += 34
  $graphics.DrawString([string]$script:printData.company.address, $regular, $brush, $x, $y)
  $y += 20
  $graphics.DrawString([string]$script:printData.company.phone, $regular, $brush, $x, $y)
  $y += 32
  $graphics.DrawString([string]$script:printData.invoice.invoiceNumber, $bold, $brush, $x, $y)
  $graphics.DrawString([string]$script:printData.invoice.invoiceDate, $regular, $brush, ($x + 350), $y)
  $y += 24
  $graphics.DrawString(('Customer: ' + [string]$script:printData.invoice.partyName), $regular, $brush, $x, $y)
  $y += 30
  $start = $script:pageIndex * $script:itemsPerPage
  $end = [Math]::Min($start + $script:itemsPerPage, $script:printData.invoice.items.Count)
  for ($i = $start; $i -lt $end; $i++) {
    $item = $script:printData.invoice.items[$i]
    $line = '{0,-32} {1,7} x {2,10:N2} {3,12:N2} {4}' -f ([string]$item.name).Substring(0, [Math]::Min(32, ([string]$item.name).Length)), $item.quantity, $item.rate, $item.total, $script:printData.company.currency
    $graphics.DrawString($line, $regular, $brush, $x, $y)
    $y += 20
  }
  $script:pageIndex++
  $eventArgs.HasMorePages = $script:pageIndex -lt $script:pageCount
  if (-not $eventArgs.HasMorePages) {
    $y += 18
    $graphics.DrawString(('Discount: ' + [string]$script:printData.company.currency + ' ' + [string]$script:printData.invoice.discount), $regular, $brush, $x, $y)
    $y += 22
    $graphics.DrawString(('Total: ' + [string]$script:printData.company.currency + ' ' + [string]$script:printData.invoice.total), $bold, $brush, $x, $y)
    $y += 24
    $graphics.DrawString(('Paid: ' + [string]$script:printData.company.currency + ' ' + [string]$script:printData.invoice.paid), $regular, $brush, $x, $y)
    $y += 22
    $graphics.DrawString(('Balance due: ' + [string]$script:printData.company.currency + ' ' + [string]$script:printData.invoice.remaining), $bold, $brush, $x, $y)
    $y += 24
    $graphics.DrawString(('Notes: ' + [string]$script:printData.invoice.notes), $regular, $brush, $x, $y)
  }
  $regular.Dispose()
  $bold.Dispose()
  $title.Dispose()
})
$document.Print()
$document.Dispose()
`;

function executePowerShell(script, payload, platform = process.platform) {
  if (platform !== 'win32') {
    return Promise.reject(Object.assign(new Error('Host printing is available only on Windows'), { status: 501 }));
  }
  return new Promise((resolve, reject) => {
    const child = spawn('powershell.exe', ['-NoLogo', '-NoProfile', '-NonInteractive', '-Command', script], {
      windowsHide: true,
      stdio: ['pipe', 'pipe', 'pipe']
    });
    let stdout = '';
    let stderr = '';
    let settled = false;
    const timeout = setTimeout(() => {
      child.kill();
      if (!settled) {
        settled = true;
        reject(Object.assign(new Error('Windows print operation timed out'), { status: 504 }));
      }
    }, 30_000);
    const append = (current, chunk) => {
      const value = current + chunk.toString('utf8');
      if (value.length > 64_000) {
        child.kill();
        throw Object.assign(new Error('Windows print adapter returned too much output'), { status: 502 });
      }
      return value;
    };
    child.stdout.on('data', chunk => {
      try { stdout = append(stdout, chunk); } catch (error) {
        if (!settled) { settled = true; clearTimeout(timeout); reject(error); }
      }
    });
    child.stderr.on('data', chunk => {
      try { stderr = append(stderr, chunk); } catch (error) {
        if (!settled) { settled = true; clearTimeout(timeout); reject(error); }
      }
    });
    child.once('error', error => {
      if (settled) return;
      settled = true;
      clearTimeout(timeout);
      reject(Object.assign(new Error(`Could not start the Windows print adapter: ${error.message}`), { status: 503 }));
    });
    child.once('close', code => {
      if (settled) return;
      settled = true;
      clearTimeout(timeout);
      if (code !== 0) return reject(Object.assign(new Error(stderr.trim() || `Windows print adapter exited with code ${code}`), { status: 502 }));
      resolve(stdout.trim());
    });
    if (payload === undefined) child.stdin.end();
    else child.stdin.end(JSON.stringify(payload), 'utf8');
  });
}

function createPrinterService({ platform = process.platform, execute = (script, payload) => executePowerShell(script, payload, platform) } = {}) {
  async function listPrinters() {
    if (platform !== 'win32') return [];
    const result = await execute(LIST_PRINTERS_SCRIPT);
    if (!result) return [];
    let parsed;
    try { parsed = JSON.parse(result); }
    catch { throw Object.assign(new Error('Windows print adapter returned invalid printer data'), { status: 502 }); }
    const names = Array.isArray(parsed) ? parsed : [parsed];
    return names.filter(name => typeof name === 'string' && name.trim()).map(name => name.trim());
  }

  async function printInvoice(invoice, company, printerName) {
    if (typeof printerName !== 'string' || !printerName.trim() || printerName.length > 256) {
      throw Object.assign(new Error('Choose a valid configured printer'), { status: 400 });
    }
    const name = printerName.trim();
    if (!(await listPrinters()).includes(name)) {
      throw Object.assign(new Error('Configured printer is not installed on this host'), { status: 400 });
    }
    const payload = {
      printerName: name,
      company: {
        name: String(company.name || company.companyName || '').slice(0, 160),
        address: String(company.address || '').slice(0, 500),
        phone: String(company.phone || '').slice(0, 40),
        currency: ['PKR', 'USD'].includes(company.currency) ? company.currency : 'PKR'
      },
      invoice: {
        invoiceNumber: String(invoice.invoiceNumber || '').slice(0, 80),
        invoiceDate: String(invoice.invoiceDate || '').slice(0, 30),
        partyName: String(invoice.partyName || '').slice(0, 160),
        items: invoice.items.map(item => ({
          name: String(item.name || '').slice(0, 200),
          quantity: Number(item.quantity),
          rate: Number(item.rate),
          total: Number(item.total)
        })),
        discount: Number(invoice.discount || 0),
        total: Number(invoice.total),
        paid: Number(invoice.paid || 0),
        remaining: Number(invoice.remaining || 0),
        notes: String(invoice.notes || '').slice(0, 1000)
      }
    };
    await execute(PRINT_DOCUMENT_SCRIPT, payload);
    return { printed: true, invoiceNumber: payload.invoice.invoiceNumber, printerName: name };
  }

  async function testPrinter(printerName, company = {}) {
    const invoice = {
      id: 'synthetic-printer-test',
      invoiceNumber: 'PRINTER-TEST',
      invoiceDate: new Date().toISOString().slice(0, 10),
      partyName: 'Synthetic printer test',
      items: [{ name: 'Test page - no business transaction', quantity: 1, rate: 0, total: 0 }],
      discount: 0, total: 0, notes: 'Printer setup test. This is not a business invoice.'
    };
    return printInvoice(invoice, company, printerName);
  }

  return { listPrinters, printInvoice, testPrinter };
}

module.exports = { createPrinterService, executePowerShell };
