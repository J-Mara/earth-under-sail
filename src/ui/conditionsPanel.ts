/** Side panel listing every condition at the pinned point. */

import type { Conditions, WaveTrain } from '../sim/env/types';
import { fromDir, speedOf, towardDir } from '../sim/env/types';
import { DEG } from '../sim/units';
import { beaufort, compassPoint, formatBearing, formatKnots, formatLat, formatLon, formatMetres, formatSigned } from './format';

interface Row {
  value: HTMLElement;
  arrow: HTMLElement | null;
}

const ROWS = [
  ['Wind', 'wind', true], ['Gusts', 'gust', false], ['Force', 'force', false],
  ['Sea state', 'waves', true], ['Wind waves', 'windWaves', true], ['Swell', 'swell', true],
  ['Current', 'current', true], ['Sea level', 'seaLevel', false],
  ['Sea temperature', 'seaTemp', false], ['Air temperature', 'airTemp', false], ['Pressure', 'pressure', false],
  ['Rain', 'precip', false], ['Cloud cover', 'cloud', false], ['Visibility', 'visibility', false],
] as const;

type RowId = (typeof ROWS)[number][1];

const GROUPS: [string, RowId[]][] = [
  ['Wind', ['wind', 'gust', 'force']],
  ['Waves', ['waves', 'windWaves', 'swell']],
  ['Water', ['current', 'seaLevel', 'seaTemp']],
  ['Sky', ['airTemp', 'pressure', 'precip', 'cloud', 'visibility']],
];

export class ConditionsPanel {
  readonly element: HTMLElement;
  private readonly title: HTMLElement;
  private readonly status: HTMLElement;
  private readonly body: HTMLElement;
  private readonly rows = new Map<RowId, Row>();
  private place: 'land' | 'sea' | 'inland water' | null = null;
  private hasOceanData = false;

  constructor() {
    this.element = el('aside', 'panel');
    this.title = el('h2', 'panel-title');
    this.status = el('p', 'panel-status');
    this.body = el('div', 'panel-body');
    this.element.append(this.title, this.status, this.body);

    for (const [groupName, ids] of GROUPS) {
      const section = el('section', 'group');
      section.append(el('h3', 'group-title', groupName));
      for (const id of ids) {
        const [label, , hasArrow] = ROWS.find((r) => r[1] === id)!;
        const row = el('div', 'row');
        const value = el('span', 'row-value', '–');
        const arrow = hasArrow ? el('span', 'row-arrow', '↑') : null;
        row.append(el('span', 'row-label', label), value);
        if (arrow) row.append(arrow);
        section.append(row);
        this.rows.set(id, { value, arrow });
      }
      this.body.append(section);
    }
    this.showEmpty();
  }

  showEmpty(): void {
    this.title.textContent = 'Conditions';
    this.status.textContent = 'Click anywhere on the globe to read the conditions there.';
    this.body.hidden = true;
  }

  showLoading(lat: number, lon: number): void {
    this.title.textContent = `${formatLat(lat)}  ${formatLon(lon)}`;
    this.status.textContent = 'Loading conditions…';
    this.body.hidden = true;
  }

  showError(message: string): void {
    this.status.textContent = message;
    this.status.classList.add('is-error');
    this.body.hidden = true;
  }

  /**
   * @param c conditions now
   * @param seaLevelRate rate of change of sea level, metres per hour, or null
   */
  show(lat: number, lon: number, c: Conditions, seaLevelRate: number | null): void {
    this.title.textContent = `${formatLat(lat)}  ${formatLon(lon)}`;
    this.status.classList.remove('is-error');
    this.hasOceanData = c.current !== null || c.waves !== null;
    this.writeStatus();
    this.body.hidden = false;

    const windSpeed = speedOf(c.wind);
    const windFrom = fromDir(c.wind);
    this.set('wind', `${formatKnots(windSpeed)} from ${compassPoint(windFrom)} ${formatBearing(windFrom)}`, towardDir(c.wind));
    this.set('gust', c.gust === null ? null : formatKnots(c.gust));
    const bf = beaufort(windSpeed);
    this.set('force', `${bf.force} · ${bf.name}`);

    this.setWave('waves', c.waves);
    this.setWave('windWaves', c.windWaves);
    this.setWave('swell', c.swell);

    if (c.current) {
      const set = towardDir(c.current);
      this.set('current', `${formatKnots(speedOf(c.current), 2)} to ${compassPoint(set)} ${formatBearing(set)}`, set);
    } else {
      this.set('current', null);
    }
    if (c.seaLevel === null) {
      this.set('seaLevel', null);
    } else {
      const trend =
        seaLevelRate === null || Math.abs(seaLevelRate) < 0.005 ? 'steady' : `${seaLevelRate > 0 ? 'rising' : 'falling'} ${Math.abs(seaLevelRate).toFixed(2)} m/h`;
      this.set('seaLevel', `${formatSigned(c.seaLevel, 2, 'm')} · ${trend}`);
    }
    this.set('seaTemp', c.seaTemp === null ? null : `${c.seaTemp.toFixed(1)} °C`);

    this.set('airTemp', c.airTemp === null ? null : `${c.airTemp.toFixed(1)} °C`);
    this.set('pressure', c.pressure === null ? null : `${(c.pressure / 100).toFixed(1)} hPa`);
    this.set('precip', c.precipitation === null ? null : c.precipitation < 0.005 ? 'None' : `${c.precipitation.toFixed(2)} mm/h`);
    this.set('cloud', c.cloudCover === null ? null : `${Math.round(c.cloudCover * 100)} %`);
    this.set('visibility', c.visibility === null ? null : c.visibility >= 20_000 ? '> 10 nmi' : `${(c.visibility / 1852).toFixed(1)} nmi`);
  }

  /** Tell the panel what the land map says about the pinned point (null = not known yet). */
  setPlace(place: 'land' | 'sea' | 'inland water' | null): void {
    if (place === this.place) return;
    this.place = place;
    this.writeStatus();
  }

  private writeStatus(): void {
    if (this.place === 'land') this.status.textContent = 'On land: wind and sky only.';
    else if (this.place === 'inland water') this.status.textContent = 'Inland water: no wave, current or tide data here.';
    else if (!this.hasOceanData) this.status.textContent = 'No ocean data here: wind and sky only.';
    else this.status.textContent = 'Blended from the four nearest data grid points.';
  }

  private setWave(id: RowId, w: WaveTrain | null): void {
    if (!w) return this.set(id, null);
    // Arrow shows the way the waves travel, opposite to where they come from.
    this.set(id, `${formatMetres(w.height)} · ${w.period.toFixed(1)} s · from ${compassPoint(w.fromDir)}`, w.fromDir + Math.PI);
  }

  private set(id: RowId, text: string | null, arrowToward?: number): void {
    const row = this.rows.get(id)!;
    row.value.textContent = text ?? '–';
    if (row.arrow) {
      const visible = text !== null && arrowToward !== undefined;
      row.arrow.style.visibility = visible ? 'visible' : 'hidden';
      if (visible) row.arrow.style.transform = `rotate(${(arrowToward / DEG).toFixed(0)}deg)`;
    }
  }
}

export function el<K extends keyof HTMLElementTagNameMap>(tag: K, className?: string, text?: string): HTMLElementTagNameMap[K] {
  const node = document.createElement(tag);
  if (className) node.className = className;
  if (text !== undefined) node.textContent = text;
  return node;
}
