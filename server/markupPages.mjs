/**
 * Resorts whose lift status is plain markup, read with a real HTML parser
 * (node-html-parser) and the resort's own markup, each checked against the
 * live page on 2026-12-28 with robots.txt allowing it. Each entry returns
 * [lift name, status word] pairs; `liftsFromRows` in index.mjs counts them.
 *
 * `trails` reads the page's own count of open runs, where it prints one.
 * `form` is the POST the resort's own page makes to fill the list in.
 * `json` marks a page that answers with JSON; `rows` then gets the payload.
 * `updatedAt` is the board's own timestamp, so a forgotten board reads as stale.
 *
 * Not covered, and why (checked the same day):
 *  - Mountain High's robots.txt turns away every robot, and Mt. Baldy's closes the address its chair list comes from.
 *  - Bear Valley and China Peak build their lists in the browser, from a private back end.
 *  - Ski Cooper posts its report as a picture; Cherry Peak's site is an empty directory.
 *  - Taos, Silverton, Howelsen Hill and Badger Pass publish no lift list.
 */
const text = (node) => (node ? node.text.replace(/(?:&nbsp;|\s)+/g, ' ').trim() : '');
const cells = (row) => row.querySelectorAll('td');
const isTubing = (name) => /tubing/i.test(name);

/** "26/96 Trails Open", "Trails 39 of 85": the numbers `pattern` captures, as { open, total }. */
const shareIn = (root, pattern) => {
  const found = pattern.exec(text(root));
  return found && { open: Number(found[1]), total: Number(found[2]) };
};
const openShare = (words) => ({ open: words.filter((word) => !/closed/i.test(word)).length, total: words.length });

/** Mountain Capital Partners' resorts share one site: status is the list item's class, `m-lift-status-open`. */
const mountainCapital = (url) => ({
  url,
  rows: (root) =>
    root
      .querySelectorAll('li')
      .filter((li) => /^m-lift-status-/.test(li.getAttribute('class') ?? ''))
      .map((li) => [text(li.querySelector('h3')), (li.getAttribute('class') ?? '').replace(/^m-lift-status-/, '')]),
  trails: (root) => shareIn(root, /(\d+) of (\d+) Trails Open/i),
});

/** Wolf Creek prints how many lifts are open and never which; this is how many it has. */
const WOLF_CREEK_LIFTS = 10;

export const MARKUP_PAGES = {
  telluride: {
    url: 'https://tellurideskiresort.com/snow-report',
    // Status is the row's icon. The last column holds the day's hours, or the
    // word CLOSED, which wins: on 2026-10-31 the icon beside it still read open.
    // The free gondola is town transport, not a ski lift.
    rows: (root) =>
      root
        .querySelectorAll('.tsr-report-app-lift-status tbody tr')
        .map((tr) => [cells(tr), tr.querySelector('[class*="tsr-report-app-icon-"]')?.getAttribute('class')])
        .map(([td, icon]) => [text(td[1]), /closed/i.test(text(td[3])) ? 'closed' : /icon-(open|hold|closed)/.exec(icon ?? '')?.[1]])
        .filter(([name]) => !/free gondola/i.test(name)),
    // The page's own count of runs: "Open 67/149 Groomed 36/149". The lift count beside it is not groomed.
    trails: (root) => {
      const summary = root.querySelectorAll('.tsr-report-app-lifts-wrapper').map(text).find((line) => /groomed/i.test(line));
      const counts = /open\s*(\d+)\s*\/\s*(\d+)/i.exec(summary ?? '');
      return counts && { open: Number(counts[1]), total: Number(counts[2]) };
    },
  },
  monarch: {
    url: 'https://skimonarch.com/conditions/',
    rows: (root) =>
      root
        .querySelectorAll('.lifts-table tbody tr')
        .map(cells)
        .map((td) => [text(td[0]), text(td[1])])
        .filter(([name]) => !isTubing(name)),
  },
  sunlight: {
    url: 'https://sunlightmtn.com/explore/mountain-status/',
    // A bare list under the LIFTS heading: <li><span>Primo Chair</span><span>CLOSED</span></li>.
    rows: (root) =>
      root
        .querySelectorAll('.elementor-shortcode li')
        .map((li) => li.querySelectorAll('span').map(text))
        .filter(([name, status]) => /chair|carpet|conveyor/i.test(name ?? '') && status),
    trails: (root) => shareIn(root, /Open Trails\s*(\d+)\s*\/\s*(\d+)/i),
  },
  powderhorn: {
    url: 'https://www.powderhorn.com/conditions/',
    rows: (root) =>
      root
        .querySelectorAll('.pgri-clist--lifts .pgri-clist__row')
        .map((row) => [text(row.querySelector('.pgri-clist__name')), text(row.querySelector('.pgri-clist__pill'))]),
    trails: (root) => shareIn(root, /(\d+) of (\d+) runs open/i),
  },
  echo: {
    url: 'https://echomtn.com/mountain-conditions',
    // The tally beneath the icons isn't kept up ("0 of 3" lifts under three open ones on 2026-12-28), so the icons
    // are read, and a lift counts as open only while some run is.
    rows: (root) => {
      const icon = (node, kind) => /\/(open|closed|projected)\.svg/.exec(node.querySelector(`.${kind}`)?.getAttribute('src') ?? '')?.[1];
      const runOpen = root.querySelectorAll('.runs .item').some((run) => icon(run, 'run-status') === 'open');
      return root.querySelectorAll('.lifts .item').map((lift) => {
        const status = icon(lift, 'lift-status');
        return [text(lift), status === 'open' && !runOpen ? 'closed' : status];
      });
    },
    trails: (root) => openShare(root.querySelectorAll('.runs .item img.run-status').map((img) => img.getAttribute('src') ?? '')),
  },
  granby: {
    url: 'https://granbyranch.com/mountain-info/',
    rows: (root) =>
      root
        .querySelectorAll('.gbr-trail-row--lift')
        .map((row) => [text(row.querySelector('.gbr-trail-row__name')), row.querySelector('.gbr-trail-icon')?.getAttribute('aria-label')]),
    trails: (root) =>
      openShare(
        root
          .querySelectorAll('.gbr-trail-row')
          .filter((row) => !row.classList.contains('gbr-trail-row--lift'))
          .map((row) => row.getAttribute('class')),
      ),
  },
  'wolf-creek': {
    url: 'https://wolfcreekski.com/wcs-snow-report/',
    rows: (root) => {
      const label = root.querySelectorAll('.report-text').find((node) => /^lifts open$/i.test(text(node)));
      const figure = text(label?.parentNode.querySelector('.report-figure'));
      const open = /^\d+$/.test(figure) ? Number(figure) : NaN;
      if (!(open <= WOLF_CREEK_LIFTS)) return [];
      return Array.from({ length: WOLF_CREEK_LIFTS }, (_, i) => [`Lift ${i + 1}`, i < open ? 'open' : 'closed']);
    },
  },
  purgatory: mountainCapital('https://www.purgatory.ski/mountain/weather-conditions-webcams/'),
  brianhead: mountainCapital('https://www.brianhead.com/weather-conditions-webcams/'),
  'nordic-valley': mountainCapital('https://www.nordicvalley.ski/nordic-valley-weather-conditions-webcams/'),
  sipapu: mountainCapital('https://www.sipapu.ski/snow-report/'),
  pajarito: mountainCapital('https://www.pajarito.ski/weather-conditions-webcams/lifts-and-trails/'),
  snowbasin: {
    url: 'https://www.snowbasin.com/the-mountain/mountain-report/',
    // "Lift Closed" / "Lift Open", in the third cell's screen-reader text; the run tables beside it say "Trail Open".
    rows: (root) =>
      root
        .querySelectorAll('table tbody tr')
        .map(cells)
        .map((td) => [text(td[0]), text(td[2]?.querySelector('.sr-only'))])
        .filter(([, status]) => /^lift\s/i.test(status))
        .map(([name, status]) => [name, status.replace(/^lift\s+/i, '')]),
    trails: (root) => shareIn(root, /Trails Open\s*(\d+)\s*\/\s*(\d+)/i),
  },
  'powder-mountain': {
    url: 'https://powdermountain.com/conditions',
    // Class names carry a build hash after "__"; the part before it is the component's own.
    rows: (root) =>
      root
        .querySelectorAll('#trail-status [class*="status_lift__"]')
        .map((row) => [text(row.querySelector('[class*="status_liftName__"]')), text(row.querySelector('[class*="status_tag__"]'))]),
    trails: (root) => shareIn(root, /Trail Status\s*(\d+)\s*\/\s*(\d+)/i),
  },
  sundance: {
    url: 'https://www.sundanceresort.com/mountain-report/',
    rows: (root) => root.querySelectorAll('#lift-status tbody tr').map((tr) => [text(cells(tr)[0]), text(tr.querySelector('.status-indicator'))]),
    trails: (root) => shareIn(root, /Trails\s*(\d+)\/(\d+)/i),
  },
  'beaver-mountain': {
    url: 'https://www.skithebeav.com/mountain/conditions/',
    // Each lift is an accordion heading, "Beaver's Face Lift <span>open</span>", over the runs it serves.
    rows: (root) =>
      root.querySelectorAll('ul.lifts > li.accordion-item > a').map((a) => {
        const status = text(a.querySelector('span'));
        return [text(a).slice(0, -status.length || undefined).trim(), status];
      }),
    trails: (root) => openShare(root.querySelectorAll('ul.lifts .list_trails li span').map(text)),
  },
  'santa-fe': {
    url: 'https://www.skisantafe.com/api/lifts',
    json: true,
    rows: (payload) => payload.docs.map((lift) => [lift.name, lift.status]),
  },
  'angel-fire': {
    url: 'https://www.angelfireresort.com/trail-and-lift-status/',
    // Polar Coaster is the tubing hill's carpet.
    rows: (root) =>
      root
        .querySelectorAll('table.lift-report tr')
        .map((tr) => [text(cells(tr)[0]), text(tr.querySelector('.status'))])
        .filter(([name]) => !/polar coaster/i.test(name)),
    trails: (root) => shareIn(root, /(\d+)\s*\/\s*(\d+) Trails Open/i),
  },
  'red-river': {
    url: 'https://www.redriverskiarea.com/winter/winter-mountain/snow-report/',
    rows: (root) =>
      root
        .querySelectorAll('.SnowReport-Lift')
        .map((lift) => [text(lift.querySelector('.SnowReport-feature-title')), text(lift.querySelector('.SnowReport-item-status .SnowReport-sr-label'))]),
    trails: (root) => shareIn(root, /Trails Open\s*(\d+) of (\d+)/i),
  },
  'ski-apache': {
    url: 'https://www.skiapache.com/mountain-info/lift-trail-status/',
    rows: (root) => captioned(root, 'Current Lift Status').map((tr) => [text(cells(tr)[0]), text(tr.querySelector('.sa-booking__state'))]),
    trails: (root) => {
      const runs = captioned(root, 'Current Trail Status').map((tr) => text(tr.querySelector('.sa-booking__state')));
      return runs.length > 0 ? openShare(runs) : null;
    },
  },
  sugarbowl: {
    url: 'https://www.sugarbowl.com/conditions',
    rows: (root) =>
      root
        .querySelectorAll('.lift_status_top')
        .map((card) => [text(card.querySelector('.fw_semi_bold')), text(card.querySelector('[data-update-id$="_status_text"]'))]),
  },
  sierra: {
    url: 'https://www.sierraattahoe.com/lifts-trails-grooming/',
    rows: (root) =>
      root
        .querySelectorAll('.sierra-lift-row')
        .filter((row) => row.getAttribute('data-panel') === 'lift-status')
        .map((row) => [text(row.querySelector('h4')), text(row.querySelector('.sierra-status-badge'))])
        .filter(([name]) => !isTubing(name)),
  },
  'donner-ski-ranch': {
    url: 'https://www.donnerskiranch.com/liftstatus',
    // Typed by hand, one paragraph a lift: "Chair 1: On Hold".
    rows: (root) =>
      root
        .querySelectorAll('p')
        .map((p) => /^(Chair \d+|.*carpet.*?):\s*(.+)$/i.exec(text(p)))
        .filter(Boolean)
        .map(([, name, status]) => [name, status])
        .filter(([name]) => !isTubing(name)),
  },
  'tahoe-donner': {
    url: 'https://www.tahoedonner.com/amenities/amenities/downhill-ski/trails-conditions/conditions/',
    // Two tables, lifts then runs; status is the icon in the last cell, by the legend above them.
    rows: (root) => iconTable(root, 0),
    trails: (root) => openShare(iconTable(root, 1).map(([, status]) => status ?? 'closed')),
  },
  'dodge-ridge': {
    url: 'https://dodgeridge.com/wp-admin/admin-ajax.php',
    form: { action: 'fetch_lift_data' },
    // Its tags close out of order, so names and statuses are paired by position rather than by their box.
    rows: (root) => {
      const statuses = root.querySelectorAll('.lift-status').map(text);
      return root.querySelectorAll('.lift-name').map((name, i) => [text(name), statuses[i]]);
    },
  },
  'mt-shasta': {
    // The daily report its conditions page draws from: a published sheet, headings first, today's row last.
    url: 'https://docs.google.com/spreadsheets/d/e/2PACX-1vQrKLijbjvUVqE7ir1kH7lIaZFsbSffLLbhx2CIuaUvWGUPMSvQGlYpWtdhl3d9csujmxSZ8HuGQzcz/pubhtml/sheet?headers=false&gid=2049094853',
    rows: (root) => {
      const report = shastaReport(root);
      return ['Douglas', 'Marmot', 'Coyote', 'Gray Butte'].filter((name) => report[`${name} - Open?`]).map((name) => [name, report[`${name} - Open?`]]);
    },
    updatedAt: (root) => {
      // Pacific wall-clock time. Standard time all winter; an hour out in spring doesn't matter to a day-old check.
      const stamp = /^(\d{4}-\d{2}-\d{2}) (\d{2}:\d{2}:\d{2})$/.exec(shastaReport(root)['Local Timestamp'] ?? '');
      return stamp && Date.parse(`${stamp[1]}T${stamp[2]}-08:00`);
    },
  },
};

/** The body rows of Ski Apache's table with this caption. */
function captioned(root, caption) {
  const table = root.querySelectorAll('table').find((candidate) => text(candidate.querySelector('caption')) === caption);
  return table?.querySelectorAll('tbody tr') ?? [];
}

/** Tahoe Donner's nth table as [name, status], its icons read by the page's own legend. */
function iconTable(root, index) {
  const words = { 'fa-check-circle': 'open', 'fa-times-circle': 'closed', 'fa-clock-o': 'scheduled' };
  const rows = root.querySelectorAll('.conditions-report table')[index]?.querySelectorAll('tr') ?? [];
  return rows
    .map(cells)
    .filter((td) => td.length > 1)
    .map((td) => {
      const icon = td.at(-1).querySelector('i')?.getAttribute('class') ?? '';
      return [text(td[0]), Object.entries(words).find(([name]) => icon.includes(name))?.[1]];
    });
}

/** Mt. Shasta's newest entry, keyed by its column heading. */
function shastaReport(root) {
  const rows = root.querySelectorAll('tbody tr').map((tr) => cells(tr).map(text)).filter((row) => row.some(Boolean));
  if (rows.length < 2) return {};
  const [headings] = rows;
  const newest = rows.at(-1);
  return Object.fromEntries(headings.map((heading, i) => [heading, newest[i] ?? '']));
}
