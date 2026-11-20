import React, { useMemo, useRef, useState } from 'react';
import { Download, Printer, Copy, Share2, Check, ExternalLink } from 'lucide-react';
import { QRCodeSVG } from 'qrcode.react';
import PageHeader from '../components/ui/PageHeader';
import { tableLabel } from '../utils/table';
import { useToast } from '../components/ui/toastContext';

// Export resolution in pixels (the QR is always square).
const SIZES = { Small: 512, Medium: 1024, Large: 2048 };
const FORMATS = ['PNG', 'JPG', 'SVG'];
const COLORS = [
  { name: 'Slate', value: '#0f172a' },
  { name: 'Indigo', value: '#4f46e5' },
  { name: 'Blue', value: '#2563eb' },
  { name: 'Green', value: '#15803d' },
];

const slugFileName = (name) => name.toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-+|-+$/g, '') || 'menu';

const MAX_TABLES = 100;
const MAX_TABLE_LENGTH = 20; // same limit the order form and API use

// "1-10, Patio 1, Bar" -> ["1", ..., "10", "Patio 1", "Bar"]. Ranges are numeric; anything else is a name.
const parseTables = (input) => {
  const tables = [];
  for (const part of input.split(',')) {
    const text = part.trim();
    if (!text) continue;
    const range = text.match(/^(\d+)\s*-\s*(\d+)$/);
    if (range) {
      const [from, to] = [Number(range[1]), Number(range[2])].sort((a, b) => a - b);
      for (let n = from; n <= to && tables.length < MAX_TABLES; n += 1) tables.push(String(n));
    } else {
      tables.push(text.slice(0, MAX_TABLE_LENGTH));
    }
    if (tables.length >= MAX_TABLES) break;
  }
  return [...new Set(tables)].slice(0, MAX_TABLES);
};

const escapeHtml = (text) =>
  text.replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));

const QRGenerator = () => {
  const toast = useToast();
  const [color, setColor] = useState(COLORS[0].value);
  const [size, setSize] = useState('Medium');
  const [format, setFormat] = useState('PNG');
  const [copied, setCopied] = useState(false);
  const [perTable, setPerTable] = useState(false);
  const [tablesInput, setTablesInput] = useState('1-10');
  const [previewTable, setPreviewTable] = useState('');
  const qrBox = useRef(null);
  const printBox = useRef(null);

  let user = {};
  try {
    user = JSON.parse(localStorage.getItem('user')) || {};
  } catch {
    user = {};
  }
  const restaurantName = user.restaurant_name || 'Your restaurant';

  // The public link customers land on. The slug is friendlier than an internal id; both work.
  const menuUrl = `${window.location.origin}/menu/${user.slug || user.id || ''}`;

  // Per-table codes open the menu with the table already filled in on the order form.
  const tables = useMemo(() => (perTable ? parseTables(tablesInput) : []), [perTable, tablesInput]);
  const shownTable = perTable ? (tables.includes(previewTable) ? previewTable : tables[0] || '') : '';
  const urlFor = (table) => (table ? `${menuUrl}?table=${encodeURIComponent(table)}` : menuUrl);
  const shownUrl = urlFor(shownTable);
  const fileBase = `${slugFileName(restaurantName)}-menu-qr${shownTable ? `-table-${slugFileName(shownTable)}` : ''}`;

  const getSvgMarkup = (svg = qrBox.current?.querySelector('svg')) => {
    if (!svg) return null;
    const clone = svg.cloneNode(true);
    clone.setAttribute('xmlns', 'http://www.w3.org/2000/svg');
    const px = SIZES[size];
    clone.setAttribute('width', px);
    clone.setAttribute('height', px);
    return new XMLSerializer().serializeToString(clone);
  };

  const saveBlob = (blob, filename) => {
    const url = URL.createObjectURL(blob);
    const link = document.createElement('a');
    link.href = url;
    link.download = filename;
    document.body.appendChild(link);
    link.click();
    link.remove();
    setTimeout(() => URL.revokeObjectURL(url), 1000);
  };

  const handleDownload = () => {
    const markup = getSvgMarkup();
    if (!markup) return;

    if (format === 'SVG') {
      saveBlob(new Blob([markup], { type: 'image/svg+xml' }), `${fileBase}.svg`);
      return;
    }

    // Raster formats: draw the SVG onto a canvas with a white background so scanners get full contrast.
    const px = SIZES[size];
    const image = new Image();
    image.onload = () => {
      const canvas = document.createElement('canvas');
      canvas.width = px;
      canvas.height = px;
      const ctx = canvas.getContext('2d');
      ctx.fillStyle = '#ffffff';
      ctx.fillRect(0, 0, px, px);
      ctx.drawImage(image, 0, 0, px, px);
      const mime = format === 'JPG' ? 'image/jpeg' : 'image/png';
      canvas.toBlob((blob) => blob && saveBlob(blob, `${fileBase}.${format.toLowerCase()}`), mime, 0.95);
    };
    image.onerror = () => toast.error('Could not create the image. Try the SVG format.');
    image.src = `data:image/svg+xml;charset=utf-8,${encodeURIComponent(markup)}`;
  };

  // Opens a clean printable page (QR + name + instruction). "Save as PDF" in the print dialog gives a PDF.
  // With per-table codes, every table is printed on its own page, labelled with its number.
  const handlePrint = () => {
    const pages = perTable
      ? [...(printBox.current?.querySelectorAll('[data-table]') || [])].map((el) => ({
          table: el.dataset.table,
          markup: getSvgMarkup(el.querySelector('svg')),
        }))
      : [{ table: '', markup: getSvgMarkup() }];
    if (pages.length === 0 || pages.some((p) => !p.markup)) return;

    const win = window.open('', '_blank', 'width=800,height=1000');
    if (!win) {
      toast.error('Your browser blocked the print window. Allow pop-ups and try again.');
      return;
    }
    const safeName = escapeHtml(restaurantName);
    const body = pages
      .map(({ table, markup }) => `<section>
        <h1>${safeName}</h1>
        ${table ? `<p class="table">${escapeHtml(tableLabel(table))}</p>` : ''}
        <p>Scan to view our menu and order</p>${markup}</section>`)
      .join('');
    win.document.write(`<!doctype html><html><head><title>${safeName} menu QR</title>
      <style>
        body { font-family: system-ui, sans-serif; text-align: center; margin: 0; color: #0f172a; }
        section { padding: 48px; page-break-after: always; break-after: page; }
        section:last-child { page-break-after: auto; break-after: auto; }
        h1 { font-size: 40px; margin: 0 0 8px; }
        p { font-size: 22px; color: #475569; margin: 0 0 32px; }
        p.table { font-size: 32px; font-weight: 600; color: #0f172a; margin: 0 0 12px; }
        svg { width: 480px; height: 480px; }
      </style></head><body>${body}
      <script>window.onload = function () { window.print(); };</script></body></html>`);
    win.document.close();
  };

  const copyLink = async () => {
    try {
      await navigator.clipboard.writeText(menuUrl);
      setCopied(true);
      setTimeout(() => setCopied(false), 2000);
    } catch {
      toast.error('Could not copy automatically. Select the link and copy it.');
    }
  };

  const shareLink = async () => {
    if (navigator.share) {
      try {
        await navigator.share({ title: `${restaurantName} menu`, url: menuUrl });
      } catch {
        // The person closed the share sheet: nothing to do.
      }
    } else {
      copyLink();
    }
  };

  return (
    <div>
      <PageHeader title="QR code" description="Print this code and place it on your tables. Guests scan it to see your menu and order." />

      <div className="grid gap-6 lg:grid-cols-5">
        {/* Preview */}
        <section className="card flex flex-col items-center justify-center bg-slate-100/50 px-6 py-10 lg:col-span-3" aria-label="QR code preview">
          <div className="rounded-2xl border border-slate-200 bg-white p-8 shadow-sm">
            <div ref={qrBox} className="mx-auto w-fit">
              <QRCodeSVG value={shownUrl} size={220} fgColor={color} bgColor="#ffffff" level="M" marginSize={1} />
            </div>
            <h2 className="mt-6 text-center text-xl font-semibold text-slate-900">{restaurantName}</h2>
            {shownTable && <p className="mt-1 text-center text-base font-semibold text-slate-700">{tableLabel(shownTable)}</p>}
            <p className="mt-1 text-center text-sm text-slate-500">Scan to view our menu and order</p>
          </div>
          {perTable && tables.length > 1 && (
            <div className="mt-5 flex items-center gap-2">
              <label htmlFor="qr-preview-table" className="text-sm text-slate-600">Preview table</label>
              <select id="qr-preview-table" value={shownTable} onChange={(e) => setPreviewTable(e.target.value)} className="input w-auto py-1.5">
                {tables.map((t) => <option key={t} value={t}>{t}</option>)}
              </select>
            </div>
          )}
          {/* Every table's code, rendered off-screen so "Print" can put one per page. */}
          {perTable && (
            <div ref={printBox} className="hidden" aria-hidden="true">
              {tables.map((t) => (
                <div key={t} data-table={t}>
                  <QRCodeSVG value={urlFor(t)} size={220} fgColor={color} bgColor="#ffffff" level="M" marginSize={1} />
                </div>
              ))}
            </div>
          )}
          <p className="mt-5 max-w-sm text-center text-xs text-slate-500">
            Tip: print at least 3 cm × 3 cm and test with your phone before printing many copies.
          </p>
        </section>

        {/* Controls */}
        <div className="space-y-6 lg:col-span-2">
          <section className="card card-pad" aria-labelledby="link-h">
            <h2 id="link-h" className="card-title">Menu link</h2>
            <p className="mt-1 text-sm text-slate-500">Unique to your restaurant. It only ever shows your menu.</p>
            <input readOnly value={menuUrl} aria-label="Public menu link" onFocus={(e) => e.target.select()} className="input mt-3 bg-slate-50 text-slate-600" />
            <div className="mt-3 flex flex-wrap gap-2">
              <button type="button" onClick={copyLink} className="btn btn-secondary btn-sm">
                {copied ? <><Check size={14} /> Copied</> : <><Copy size={14} /> Copy link</>}
              </button>
              <button type="button" onClick={shareLink} className="btn btn-secondary btn-sm"><Share2 size={14} /> Share</button>
              <a href={menuUrl} target="_blank" rel="noopener noreferrer" className="btn btn-secondary btn-sm"><ExternalLink size={14} /> Open</a>
            </div>
          </section>

          <section className="card card-pad" aria-labelledby="tables-h">
            <h2 id="tables-h" className="card-title">Tables</h2>
            <div className="mt-3 grid grid-cols-2 gap-2" role="radiogroup" aria-label="QR codes for tables">
              <button type="button" role="radio" aria-checked={!perTable} onClick={() => setPerTable(false)} className={`btn btn-sm ${!perTable ? 'btn-primary' : 'btn-secondary'}`}>
                One code
              </button>
              <button type="button" role="radio" aria-checked={perTable} onClick={() => setPerTable(true)} className={`btn btn-sm ${perTable ? 'btn-primary' : 'btn-secondary'}`}>
                A code per table
              </button>
            </div>
            {perTable ? (
              <>
                <label htmlFor="qr-tables" className="label mt-4">Table numbers or names</label>
                <input id="qr-tables" value={tablesInput} onChange={(e) => setTablesInput(e.target.value)} placeholder="1-12, Patio 1, Bar" className="input" />
                <p className="hint">
                  {tables.length === 0
                    ? 'Add at least one table, for example 1-12.'
                    : `${tables.length} ${tables.length === 1 ? 'code' : 'codes'}. Guests who scan one won't need to type their table. Print gives one page per table.`}
                </p>
              </>
            ) : (
              <p className="hint">The same code works on every table. Guests type their table number when they order.</p>
            )}
          </section>

          <section className="card card-pad" aria-labelledby="style-h">
            <h2 id="style-h" className="card-title">Style</h2>
            <p className="label mt-4">Colour</p>
            <div className="flex gap-3" role="radiogroup" aria-label="QR colour">
              {COLORS.map((c) => (
                <button
                  key={c.value}
                  type="button"
                  role="radio"
                  aria-checked={color === c.value}
                  aria-label={c.name}
                  title={c.name}
                  onClick={() => setColor(c.value)}
                  style={{ backgroundColor: c.value }}
                  className={`size-8 rounded-full border-2 border-white transition ${color === c.value ? 'ring-2 ring-offset-2 ring-slate-700' : 'ring-1 ring-slate-200 hover:scale-110'}`}
                />
              ))}
            </div>
            <p className="hint">Dark colours scan best.</p>

            <p className="label mt-5">Download size</p>
            <div className="grid grid-cols-3 gap-2">
              {Object.keys(SIZES).map((sz) => (
                <button
                  key={sz}
                  type="button"
                  aria-pressed={size === sz}
                  onClick={() => setSize(sz)}
                  className={`btn btn-sm ${size === sz ? 'btn-primary' : 'btn-secondary'}`}
                >
                  {sz}
                </button>
              ))}
            </div>
            <p className="hint">{SIZES[size]} × {SIZES[size]} pixels</p>
          </section>

          <section className="card card-pad" aria-labelledby="export-h">
            <h2 id="export-h" className="card-title">Get your code</h2>
            <label htmlFor="qr-format" className="label mt-4">File format</label>
            <select id="qr-format" value={format} onChange={(e) => setFormat(e.target.value)} className="input">
              {FORMATS.map((f) => <option key={f} value={f}>{f}</option>)}
            </select>
            <div className="mt-4 grid grid-cols-2 gap-2">
              <button type="button" onClick={handleDownload} disabled={perTable && tables.length === 0} className="btn btn-primary"><Download size={16} /> {shownTable ? tableLabel(shownTable) : 'Download'}</button>
              <button type="button" onClick={handlePrint} disabled={perTable && tables.length === 0} className="btn btn-secondary"><Printer size={16} /> {perTable && tables.length > 1 ? `Print all ${tables.length}` : 'Print'}</button>
            </div>
            <p className="hint">To save a PDF, choose “Save as PDF” in the print window.</p>
          </section>
        </div>
      </div>
    </div>
  );
};

export default QRGenerator;
