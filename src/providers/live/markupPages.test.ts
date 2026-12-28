import { describe, expect, it } from 'vitest';
import { MARKUP_PAGES, parseMarkupPage } from '../../../server/index.mjs';
import { MOUNTAINS } from '@/data/mountains';
import { resortSourceFor } from '@/data/resortSources';

/** Markup trimmed from each resort's page as served on 2026-10-31 (Telluride's, and every one from `sunlight` down, on 2026-12-28); the classes and structure are theirs. */
const pages = {
  telluride: `<div class="tsr-report-app-lift-status">
    <div class="tsr-report-app-lifts"><div class="tsr-report-app-lifts-wrapper"><p>Open <span>2/17</span></p><p>On hold <span>0/17</span></p></div></div>
    <table id="tsr-report-app-lift-table"><tbody>
    <tr><td><span class="tsr-report-app-icon-open"></span></td><td>Free Gondola &#8211; Town to MV</td><td>Village</td><td>12:00am - 2:00am</td></tr>
    <tr><td><span class="tsr-report-app-icon-open"></span></td><td>Chondola</td><td>Meadows</td><td>9:00am - 4:00pm</td></tr>
    <tr><td><span class="tsr-report-app-icon-closed"></span></td><td>Village Express</td><td>Village</td><td>9:00am - 4:00pm</td></tr>
    <tr><td><span class="tsr-report-app-icon-hold"></span></td><td>Gold Hill Express</td><td>Gold Hill</td><td>9:15am - 3:15pm</td></tr>
    <tr><td><span class="tsr-report-app-icon-open"></span></td><td>Lynx</td><td>Prospect Bowl</td><td>CLOSED</td></tr>
  </tbody></table></div>
  <div class="tsr-report-app-lifts"><div class="tsr-report-app-lifts-wrapper"><p>Open <span>67/149</span></p><p>Groomed <span>36/149</span></p></div></div>`,
  monarch: `<table class="lifts-table"><tbody>
    <tr><td data-label="Lift Name"> Breezeway </td><td class="td_center_data" data-label="Status"><span style="color: red;">Closed</span></td></tr>
    <tr><td data-label="Lift Name"> Garfield </td><td class="td_center_data" data-label="Status"><span style="color: green;">Open</span></td></tr>
    <tr><td data-label="Lift Name"> Kaleidoscope (Tubing Park) </td><td class="td_center_data"><span>Open</span></td></tr>
  </tbody></table>`,
  snowbasin: `<table class="mc-lifts__table"><tbody>
    <tr><td> Allen Peak Tram </td><td class="mc__table-cell"><span class="sr-only">Tram</span></td><td class="mc__table-cell"><span class="mc__icon mc__icon-closed"></span><span class="sr-only">Lift Closed</span></td></tr>
    <tr><td> Needles Gondola </td><td class="mc__table-cell"><span class="sr-only">Gondola</span></td><td class="mc__table-cell"><span class="mc__icon mc__icon-open"></span><span class="sr-only">Lift Open</span></td></tr>
  </tbody></table>`,
  brianhead: `<ul>
    <li class="m-lift-status-closed"><div><img alt="3 Person"></div><div><h3 class="m-h-s m-lift-header">Wildflower, Chair 1 </h3></div></li>
    <li class="m-lift-status-open"><div><img alt="4 Person"></div><div><h3 class="m-h-s m-lift-header">Giant Steps Express, Chair 2</h3></div></li>
    <li class="menu-item">Not a lift</li>
  </ul>`,
  sugarbowl: `
    <div id="lift_status_05_top" class="lift_status_top"><div><div class="fw_semi_bold">Jerome Hill Express</div><span data-update-id="lift_05_hours">9:00am - 4:00pm daily</span></div><div><span data-update-id="lift_05_status_text">Closed</span></div></div>
    <div id="lift_status_07_top" class="lift_status_top"><div><div class="fw_semi_bold">Mt. Judah Express</div></div><div><span data-update-id="lift_07_status_text">On Hold</span></div></div>`,
  sierra: `
    <div data-panel="lift-status" class="wp-block-group sierra-lift-row"><div data-panel="lift-status"><h4>Easy Rider Express</h4></div><p class="sierra-status-badge">closed</p></div>
    <div data-panel="lift-status" class="wp-block-group sierra-lift-row"><div><h4>Grandview Express</h4></div><p class="sierra-status-badge">open</p></div>
    <div data-panel="lift-status" class="wp-block-group sierra-lift-row"><div><h4>Blizzard Mountain Tubing</h4></div><p class="sierra-status-badge">open</p></div>
    <div data-panel="trail-status" class="wp-block-group sierra-lift-row"><div><h4>Some Trail</h4></div><p class="sierra-status-badge">open</p></div>`,
  sunlight: `<p>Open Trails 26/77</p><div class="elementor-shortcode"><ul>
    <li><span class="sz16">Primo Chair</span><span class="sz24">CLOSED</span></li><li><span class="sz16">Segundo Chair</span><span class="sz24">OPEN</span></li></ul></div>
    <div class="elementor-shortcode"><ul><li><span>Base Depth</span><span>15"</span></li></ul></div>`,
  powderhorn: `<div class="pgri-clist pgri-clist--lifts"><p class="pgri-clist__area">West End</p>
    <div class="pgri-clist__row"><span class="pgri-clist__name"> Wild West Express </span><span class="pgri-clist__pill pgri-clist__pill--closed">Closed</span></div>
    <div class="pgri-clist__row"><span class="pgri-clist__name"> Easy Rider </span><span class="pgri-clist__pill pgri-clist__pill--hold">On Hold</span></div></div>
    <div class="pgri-groom__meta"><span><strong>17</strong> of <strong>57</strong> runs open</span></div>`,
  echo: `<div class="row lifts"><div class="item"><img class="lift-status" src="/images/open.svg"> Hot Laps Special Triple Chair</div>
    <div class="item"><img class="lift-status" src="/images/projected.svg"> Magic Vista Conveyor</div></div>
    <div class="row runs"><div class="item"><img class="run-status" src="/images/closed.svg"> Yard Sale <img class="moon-icon" src="/images/moon.svg"></div>
    <div class="item"><img class="run-status" src="/images/open.svg"> Gold Digger</div></div>
    <div class="condition-header"> Open Lift Count </div><div class="condition-content"> 0 of 3 </div>`,
  granby: `<div class="gbr-trail-row gbr-trail-row--open gbr-trail-row--lift"><span class="gbr-trail-icon" aria-label="open"></span><span class="gbr-trail-row__name">Conquest</span></div>
    <div class="gbr-trail-row gbr-trail-row--closed gbr-trail-row--lift"><span class="gbr-trail-icon" aria-label="closed"></span><span class="gbr-trail-row__name">Milestone</span></div>
    <div class="gbr-trail-row gbr-trail-row--open"><span class="gbr-trail-icon" aria-label="open"></span><span class="gbr-trail-row__name">Ace</span></div>
    <div class="gbr-trail-row gbr-trail-row--closed"><span class="gbr-trail-icon" aria-label="closed"></span><span class="gbr-trail-row__name">Bonanza Glade</span></div>`,
  'wolf-creek': `<div class="report-hourly-div"><h5 class="report-figure"><span>100</span>%</h5><div class="report-text">Open</div></div>
    <div class="report-hourly-div"><h5 class="report-figure"><span>8</span></h5><div class="report-text">lifts open</div></div>
    <div class="report-hourly-div"><h5 class="report-figure"><span>1600</span></h5><div class="report-text">Skiiable Acres</div></div>`,
  purgatory: `<h3><tspan>92</tspan><style>.donut { color: red }</style> of&nbsp;114</h3> Trails Open <ul>
    <li class="m-lift-status-open"><h3>Hermosa Park Express #3</h3></li><li class="m-lift-status-on-hold"><h3>Engineer Double #2</h3></li></ul>`,
  'powder-mountain': `<div>Trail Status<span>98</span><span>/ <!-- -->153</span></div><section id="trail-status">
    <button class="status_lift__fJfOk"><span class="status_liftName__pfK_r">Lightning Ridge</span><span class="status_tag__mNu6g">Expected</span></button>
    <button class="status_lift__fJfOk"><span class="status_liftName__pfK_r">Sundown Express</span><span class="status_tag__mNu6g">Open</span></button></section>
    <section id="terrain-status"><button class="status_lift__fJfOk"><span class="status_liftName__pfK_r">Powder Country</span><span class="status_tag__mNu6g">Closed</span></button></section>`,
  sundance: `<div><span class="status-progress__label">Trails</span> <span>39/85</span></div><div id="lift-status"><table><tbody>
    <tr><td>Outlaw Express</td><td><span class="status-indicator status-indicator--open">open</span></td><td>Daily: 9:00am - 4:30pm</td></tr>
    <tr><td>Stairway</td><td><span class="status-indicator status-indicator--closed">closed</span></td><td>Fri/Sat/Sun</td></tr></tbody></table></div>`,
  'beaver-mountain': `<ul class="accordion lifts"><li class="accordion-item"><a href="#link4"> Beaver's Face Lift <span>open</span> </a>
      <ul class="list_trails"><li class="black Open"> Canyon View <span>Open</span></li><li class="blue Groomed"> The Ridge <span>Groomed</span></li><li class="blue Closed"> The Stump <span>Closed</span></li></ul></li>
    <li class="accordion-item"><a href="#link5"> Marge's Lift <span>closed</span> </a></li></ul>`,
  'santa-fe': `{"docs":[{"id":42,"name":"Santa Fe Express","status":"Open"},{"id":45,"name":"Easy Street","status":"Closed"}],"totalDocs":2}`,
  'angel-fire': `<h2>26/96</h2> Trails Open <table class="table lift-report">
    <tr><td>Angel Express</td><td><span class="status status-open">open</span></td><td>closes at 4:00 PM</td></tr>
    <tr><td>Lift #3</td><td><span class="status status-closed">closed</span></td><td>closes at 3:30 PM</td></tr>
    <tr><td>Polar Coaster Carpet</td><td><span class="status status-open">open</span></td><td></td></tr></table>`,
  'red-river': `<h2>Trails Open</h2><dl><dd><span>27</span> of <span>64</span></dd></dl>
    <article class="SnowReport-Lift"><h3 class="SnowReport-feature-title">Copper</h3><span class="SnowReport-item-type"><span class="SnowReport-sr-label">Triple</span></span><span class="SnowReport-item-status"><span class="SnowReport-sr-label">Open</span></span></article>
    <article class="SnowReport-Lift"><h3 class="SnowReport-feature-title">Silver</h3><span class="SnowReport-item-type"><span class="SnowReport-sr-label">Quad</span></span><span class="SnowReport-item-status"><span class="SnowReport-sr-label">Closed</span></span></article>`,
  'ski-apache': `<table><caption>Current Lift Status</caption><tbody><tr><td>Triple Chair #1</td><td><span class="sa-booking__state"><img alt=""> Open </span></td></tr>
    <tr><td>Elk Quad Chair #8</td><td><span class="sa-booking__state"><img alt=""> Closed </span></td></tr></tbody></table>
    <table><caption>Current Trail Status</caption><tbody><tr><td>Ambush</td><td><span class="sa-booking__state">Open</span></td></tr>
    <tr><td>Chino</td><td><span class="sa-booking__state">Open</span></td></tr><tr><td>Bear</td><td><span class="sa-booking__state">Closed</span></td></tr></tbody></table>`,
  'donner-ski-ranch': `<p>Chair 1: On Hold</p><p>Chair 4: Open</p><p>Chair 5: Closed</p><p>Ski Moving Carpet: Open</p><p>Tubing Hill: Open</p><p>Opening Day: Saturday, November 28</p>`,
  'tahoe-donner': `<div class="conditions-report"><h2>LIFT STATUS</h2><table><tr><th>Name</th><th>Status</th></tr>
    <tr><td>Eagle Rock Chairlift</td><td><i class="fa fa-check-circle"></i></td></tr><tr><td>Snowbird Chairlift</td><td><i class="fa fa-clock-o"></i></td></tr>
    <tr><td>Magic Carpet</td><td><i class="fa fa-times-circle"></i></td></tr></table>
    <h2>TRAIL STATUS</h2><table><tr><th>Name</th><th>Level</th><th>Groomed</th><th>Status</th></tr>
    <tr><td>Mile Run</td><td><i class="fa fa-circle"></i></td><td><i class="fa fa-check-circle"></i></td><td><i class="fa fa-check-circle"></i></td></tr>
    <tr><td>Dart</td><td><i class="fa fa-square"></i></td><td><i class="fa fa-check-circle"></i></td><td><i class="fa fa-times-circle"></i></td></tr></table></div>`,
  // Its tags really do close in this order.
  'dodge-ridge': `<div class="ski-resort-lifts"><div class="lift"><span><img alt=""><div class="lift-details"><p class="lift-name">Chair 1 - Triple Nugget</p><p class="lift-status">open</p><p class="lift-type">Type: Triple Chair</p></div></div></span><div class="lift"><span><img alt=""><div class="lift-details"><p class="lift-name">Chair 4 - Comstock</p><p class="lift-status">closed</p></div></div></span><div class="lift"><span><img alt=""><div class="lift-details"><p class="lift-name">Conveyor 2</p><p class="lift-status">closed</p></div></div></span></div>`,
  'mt-shasta': `<table><tbody><tr><th>1</th><td>Timestamp</td><td>Lifts Open (#)</td><td>Douglas - Open?</td><td>Marmot - Open?</td><td>Coyote - Open?</td><td>Local Timestamp</td></tr>
    <tr><th>2</th><td>12/26/2026 7:10:00</td><td>1</td><td>Closed</td><td>Open</td><td>Closed</td><td>2026-12-26 07:10:02</td></tr>
    <tr><th>3</th><td>12/27/2026 16:36:33</td><td>2</td><td>Open</td><td>Open</td><td>Closed</td><td>2026-12-27 16:36:35</td></tr></tbody></table>`,
};

describe('plain-markup resort pages', () => {
  it('counts each resort\'s lifts from its own markup, skipping town transport and tubing', () => {
    expect(parseMarkupPage('telluride', pages.telluride)!.lifts).toMatchObject({ open: 1, hold: 1, closed: 2, unknown: 0 });
    expect(parseMarkupPage('monarch', pages.monarch)!.lifts).toMatchObject({ open: 1, closed: 1 });
    expect(parseMarkupPage('snowbasin', pages.snowbasin)!.lifts).toMatchObject({ open: 1, closed: 1 });
    expect(parseMarkupPage('brianhead', pages.brianhead)!.lifts).toMatchObject({ open: 1, closed: 1 });
    expect(parseMarkupPage('sugarbowl', pages.sugarbowl)!.lifts).toMatchObject({ hold: 1, closed: 1 });
    expect(parseMarkupPage('sierra', pages.sierra)!.lifts).toMatchObject({ open: 1, closed: 1 });
  });

  it.each([
    ['sunlight', { open: 1, closed: 1 }, [26, 77]],
    ['powderhorn', { hold: 1, closed: 1 }, [17, 57]],
    ['echo', { open: 1, scheduled: 1 }, [1, 2]],
    ['granby', { open: 1, closed: 1 }, [1, 2]],
    ['wolf-creek', { open: 8, closed: 2 }, [0, 0]],
    ['purgatory', { open: 1, hold: 1 }, [92, 114]],
    ['powder-mountain', { open: 1, scheduled: 1 }, [98, 153]],
    ['sundance', { open: 1, closed: 1 }, [39, 85]],
    ['beaver-mountain', { open: 1, closed: 1 }, [2, 3]],
    ['santa-fe', { open: 1, closed: 1 }, [0, 0]],
    ['angel-fire', { open: 1, closed: 1 }, [26, 96]],
    ['red-river', { open: 1, closed: 1 }, [27, 64]],
    ['ski-apache', { open: 1, closed: 1 }, [2, 3]],
    ['donner-ski-ranch', { open: 2, hold: 1, closed: 1 }, [0, 0]],
    ['tahoe-donner', { open: 1, scheduled: 1, closed: 1 }, [1, 2]],
    ['dodge-ridge', { open: 1, closed: 2 }, [0, 0]],
    ['mt-shasta', { open: 2, closed: 1 }, [0, 0]],
  ] as const)('reads %s', (id, lifts, [open, total]) => {
    const report = parseMarkupPage(id, pages[id])!;
    expect(report.lifts).toEqual({ open: 0, hold: 0, scheduled: 0, closed: 0, unknown: 0, ...lifts });
    expect(report.trails).toEqual({ open, total });
  });

  it("never takes Wolf Creek's acres for lifts", () => {
    expect(parseMarkupPage('wolf-creek', pages['wolf-creek'].replace('>8<', '>1600<'))).toBeNull();
  });

  it('counts no lift open at Echo while every run is closed, whatever the lift icons say', () => {
    expect(parseMarkupPage('echo', pages.echo.replace('run-status" src="/images/open.svg', 'run-status" src="/images/closed.svg'))!.lifts).toMatchObject({ open: 0, closed: 1 });
  });

  it("dates Mt. Shasta's board by its newest entry, so a forgotten one reads as stale", () => {
    expect(new Date(parseMarkupPage('mt-shasta', pages['mt-shasta'])!.boardUpdatedAt!).toISOString()).toBe('2026-12-28T00:36:35.000Z');
  });

  it("reads Telluride's own count of open runs, not its lift count, and no runs from a page that gives none", () => {
    expect(parseMarkupPage('telluride', pages.telluride)!.trails).toEqual({ open: 67, total: 149 });
    expect(parseMarkupPage('monarch', pages.monarch)!.trails).toEqual({ open: 0, total: 0 });
  });

  it('reads a redesigned page as unavailable, never as closed', () => {
    for (const id of Object.keys(MARKUP_PAGES)) expect(parseMarkupPage(id, '<html><body>New site!</body></html>')).toBeNull();
  });

  it('wires every markup page to a mountain, and back', () => {
    const wired = MOUNTAINS.map((m) => resortSourceFor(m.id).officialFeed).filter((f) => f?.kind === 'markup').map((f) => f!.id);
    expect(wired.sort()).toEqual(Object.keys(MARKUP_PAGES).sort());
  });
});
