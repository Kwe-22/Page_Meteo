// Lit les marées de Dahouet sur maree.shom.fr (page affichée dans un navigateur sans écran)
// et écrit marees.json à la racine du dépôt. N'écrit rien si les données semblent invalides.
//
// Le site du SHOM est parfois lent : le robot réessaie plusieurs fois avant d'abandonner,
// et n'attend pas que « tout » soit chargé (réseau au repos), seulement que les horaires s'affichent.
import { chromium } from 'playwright';
import { writeFileSync } from 'node:fs';
import { parseTides, validateTides } from './parse-marees.mjs';

const parisDate = (d = new Date()) => d.toLocaleDateString('sv-SE', { timeZone: 'Europe/Paris' });
const DATE = process.env.DATE || parisDate();
const URL_PAGE = process.env.SHOM_URL || `https://maree.shom.fr/harbor/DAHOUET/hlt/0?date=${DATE}&utc=standard`;
const OUT_FILE = process.env.OUT_FILE || new URL('../marees.json', import.meta.url).pathname;

const ATTEMPTS     = Number(process.env.ATTEMPTS || 3);
const NAV_TIMEOUT  = Number(process.env.NAV_TIMEOUT_MS || 45000);   // ouverture de la page
const DATA_TIMEOUT = Number(process.env.DATA_TIMEOUT_MS || 45000);  // apparition des horaires
const RETRY_PAUSE  = Number(process.env.RETRY_PAUSE_MS || 20000);   // pause avant un nouvel essai (× n° de l'essai)

const sleep = ms => new Promise(r => setTimeout(r, ms));

/* Un essai : ouvre la page, attend les horaires, les lit et les contrôle. Lève une erreur sinon. */
async function attempt(browser) {
  const context = await browser.newContext({ locale: 'fr-FR', timezoneId: 'Europe/Paris' });
  try {
    const page = await context.newPage();
    await page.goto(URL_PAGE, { waitUntil: 'domcontentloaded', timeout: NAV_TIMEOUT });
    // On attend que les horaires soient affichés (ligne « BM » ou « PM »)
    await page.waitForFunction(() => /\b(BM|PM)\s+\d{1,2}:\d{2}/.test(document.body.innerText), null, { timeout: DATA_TIMEOUT });
    await page.waitForTimeout(1500);   // laisse finir l'affichage des 7 jours
    const text = await page.evaluate(() => document.body.innerText);

    const days = parseTides(text);
    const errs = validateTides(days);
    if (days[0]?.date !== DATE) errs.push(`le premier jour lu est ${days[0]?.date}, ${DATE} attendu`);
    if (errs.length) throw new Error('données refusées :\n- ' + errs.join('\n- '));
    return days;
  } finally {
    await context.close();
  }
}

const browser = await chromium.launch();
let days = null;
try {
  for (let n = 1; n <= ATTEMPTS; n++) {
    try {
      days = await attempt(browser);
      if (n > 1) console.log(`Réussi à l'essai ${n}/${ATTEMPTS}.`);
      break;
    } catch (e) {
      console.error(`Essai ${n}/${ATTEMPTS} échoué : ${String(e.message).split('\n')[0]}`);
      if (e.message.includes('\n- ')) console.error(e.message.split('\n').slice(1).join('\n'));
      if (n < ATTEMPTS) await sleep(RETRY_PAUSE * n);
    }
  }
} finally {
  await browser.close();
}

if (!days) {
  console.error(`Abandon après ${ATTEMPTS} essais : marees.json non modifié.`);
  process.exit(1);
}

const out = {
  source: 'maree.shom.fr',
  port: 'Dahouet',
  updated: new Date().toISOString(),
  days,
};
writeFileSync(OUT_FILE, JSON.stringify(out, null, 2) + '\n');
console.log(`marees.json écrit : ${days.length} jours, du ${days[0].date} au ${days.at(-1).date}`);
