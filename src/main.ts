import './styles.css';
import { MapScreen } from './app/mapScreen';
import { SailScreen } from './app/sailScreen';
import { LandTiles } from './data/landTiles';
import { OpenMeteoEnvironment } from './data/openMeteo';

type ScreenName = 'map' | 'sail';

const root = document.getElementById('app')!;
const env = new OpenMeteoEnvironment();
const land = new LandTiles();

const header = document.createElement('header');
header.className = 'topbar';
header.innerHTML =
  '<span class="brand">Earth Under Sail</span>' +
  '<span class="tagline">Real wind, waves, currents and tides on a true-scale globe</span>' +
  '<nav class="tabs" aria-label="View">' +
  '<button type="button" class="tab" data-screen="map">Map</button>' +
  '<button type="button" class="tab" data-screen="sail">Sail</button>' +
  '</nav>';

const sailScreen = new SailScreen(env, land);
const mapScreen = new MapScreen(env, land, sailScreen, (lat, lon) => {
  sailScreen.sailFrom(lat, lon);
  show('sail');
});
root.append(header, mapScreen.element, sailScreen.element);

function show(name: ScreenName): void {
  for (const tab of header.querySelectorAll<HTMLButtonElement>('.tab')) {
    tab.classList.toggle('is-active', tab.dataset.screen === name);
  }
  mapScreen.element.hidden = name !== 'map';
  sailScreen.element.hidden = name !== 'sail';
  if (name === 'sail') {
    mapScreen.onHide();
    sailScreen.show();
  } else {
    sailScreen.hide();
    mapScreen.onShow();
  }
}

for (const tab of header.querySelectorAll<HTMLButtonElement>('.tab')) {
  tab.addEventListener('click', () => show(tab.dataset.screen as ScreenName));
}

// While developing, make the app's parts reachable from the browser console for poking at.
if (import.meta.env.DEV) Object.assign(window, { sim: { sailScreen, mapScreen, env, land } });

// Go straight back to a voyage in progress.
show(sailScreen.resumed || location.hash === '#sail' ? 'sail' : 'map');
