# AGENTS.md — projectregels voor agents (Vibe / Claude / Copilot / mensen)

Dit is een single-file webapplicatie: alle HTML, CSS en JavaScript staat in `index.html`
(~8.000 regels). Er is geen build-step, geen bundler, geen package.json. De app draait
direct als statische pagina (GitHub Pages).

## Harde regels (schendingen hebben al vier storingen veroorzaakt)

1. **Voer vóór elke commit uit:** `./scripts/check-all.sh`
   - JS-syntaxcontrole van alle inline `<script>` blokken
   - HTML-structuurcontrole (tag-nesting, IIFE-balans, ID-referenties)
   - Sectiecontrole: elke `// ----` sectie apart geparseerd, zodat haakjes-
     en quote-fouten aan één sectie worden toegeschreven, plus controle dat
     verplichte ankerblokken bestaan (tab-navigatie, Firebase-init, clampScore,
     setStatus, foutVolledig, OPHAALPOOL, loadCloud, accuratesse-rapporten) —
     deze blokken zijn ooit verloren gegaan bij een herstructurering
   - Bij falen: commit weigeren en eerst oplossen.

2. **Module-volgorde in `index.html` is bewust en moet behouden blijven:**
   1. Bronopties en patronen (`EULER_*`, `ISIN_RE`)
   2. Gegevenstabellen en toestand (`SECTOR`, `NAAM_BIJ_ISIN`, `PORTFOLIO`, ...)
   3. Centrale modules (`NAAM`, `VELD`, `BRON`)
   4. Scorefuncties (momentum/waardering/groei/kwaliteit)
   5. Databronnen (`enrichFinnhub`, `enrichEulerpool`, ...)
   6. Weergave (`render`, `renderPortfolio`, `renderEtf`)
   7. Koppelingen aan knoppen (`onclick`/`onchange`) — **altijd binnen DOMContentLoaded of na de DOM**
   Elk blok gebruikt alleen wat erboven staat; verplaatsen leidt tot "is not defined".
   Het grote scriptblok is ingedeeld in 16 lagen, gemarkeerd met `// ====`-banners
   en een architectuur-inhoudsopgave direct na `<script>`. Van boven naar benen:
   1. Bronopties & configuratie · 2. Gedeelde toestand & lookup-tabellen ·
   3. Centrale infrastructuur (ophaalpool, naamgeving, archief, veldweergave) ·
   4. Scoremethodiek · 5. Kerndata & ophalen (enrich-functies, universa,
   holding-detectie) · 6. Sorteer-helpers · 7. Overlap/broker/onderzoek ·
   8. Nieuws & signaal-factoren · 9. Weergave-modules · 10. Universa & holdings ·
   11. Datacache/call-teller · 12. Opslaglaag & sleutelbeheer · 13. ETF-databronnen ·
   14. ETF-beoordeling · 15. Portefeuille-analyse · 16. Firebase-cloud-sync
   (inloggen, laden en opslaan). Nieuwe code hoort in de laag die
   erbij past; bij herindeling banners en de inhoudsopgave meeveranderen.

3. **Sectiestructuur is de index van het scriptblok:**
   - Elke functionele eenheid begint met een top-level `// ---- naam ----` header
     (kolom 0). Ingesprongen headers zijn sub-secties binnen één functie.
   - Bij het toevoegen/verwijderen/herbenoemen van een sectie: de inhoudsopgave
     bovenaan het scriptblok en `node scripts/gen-section-index.js` synchroon houden.
   - Bij elke wijziging in een sectie wordt het hele blok gecontroleerd door
     `scripts/check-sections.js` (draait automatisch mee in `check-all.sh`):
     syntaxfouten worden aan de exacte sectie toegeschreven en ontbrekende
     ankerblokken (tab-navigatie, Firebase-init, centrale functies) vallen
     direct op in plaats van maanden onopgemerkt te blijven.
3. **Event listeners (tabs, knoppen, login) horen BINNEN een
   `document.addEventListener('DOMContentLoaded', ...)` handler**, nooit los in de
   globale scope. De tab-bug en de login-bug zijn hierdoor ontstaan.

4. **IIFE's `(function(){ ... })();` moeten volledig gesloten zijn.** De login-bug
   ontstond doordat de sluiting ontbrak en code van een ander blok binnen de IIFE
   terechtkwam. De structuurcheck (check-structure.js) vangt dit nu af.

5. **Firebase initialisatie staat in `(function initFirebase(){ ... })();`** bij de
   cloud-sync sectie en voert zichzelf uit. Niet los aanroepen en niet verplaatsen:
   een dubbele of vroege aanroep reset de auth-state.

6. **Scoremethodiek**: dit is een winstmaximalisatie-tool. De eigenaar hertest de
   scoremethodiek regelmatig tegen opgehaalde historische data. Bij wijzigingen aan
   scorefuncties (`totalScore`, `etfTotalScore`, etc.):
   - schaal 0-100 houden, met neutraal midden rond 50
   - `Math.max(0, Math.min(100, ...))` clamping behouden
   - ontbrekende data => neutrale 50-score, nooit 0
   - **zo veel mogelijk gebaseerd op de getrokken rapporten**: elke weging, factor of
     drempel in de score moet herleidbaar zijn tot wat de aangesloten databronnen
     (Eulerpool, Finnhub, SecuritiesDB) werkelijk leveren — niet op verzonnen aannames.
     Waar een bron geen onderbouwing geeft, ontbreekt de factor liever dan dat hij op
     gevoel wordt ingevuld
   - **wetenschappelijke en historische basis waar mogelijk**: de voorkeur gaat naar
     factoren die in onderzoek en historische rendementsdata onderbouwd zijn
     (bv. momentum, kwaliteit, lage kosten bij ETF's). Bij twijfel: leg in het commit-
     bericht uit welk bewijs een keuze draagt, en toets nieuwe factoren eerst via de
     accuratesse-meting (Tracking-tab) voordat ze meewegen

7. **UI-wijzigingen**: lichter en cleaner is welkom, maar **nooit informatieverlies**.
   Kolommen, tooltips en uitleg bevatten bewust veel context; verwijder niets zonder
   expliciete opdracht.

8. **Centraal beheer**: frontend én backend worden zo centraal mogelijk aangestuurd,
   zodat een aanpassing zo weinig mogelijk fouten met zich meebrengt. Concreet:
   - gewenste gedraging hoort in één centrale functie/module (zoals `setStatus()` voor
     statusbalken, `clampScore()` voor scoregrenzen, `foutVolledig()` voor
     foutmeldingen, `OPHAALPOOL` voor aanroepen) — nieuwe code sluit daarop aan in
     plaats van een eigen kopie te maken
   - bestaat er nog geen centrale plek, maak die dan (één module) en koppel de bestaande
     plekken eraan; documenteer de module met een `// ---- naam ----` sectie-headers
   - gedeelde opmaak hoort in de CSS-klassen (`.verborgen`, `.muted-klein`, etc.),
     niet in herhaalde inline styles
   - duplicaat-logica is een bug in wording: bij de derde kopie hoort geabstraheerd te
     worden

9. **Responsive**: de app moet volledig bedienbaar zijn op smartphone én desktop.
   - nieuwe UI werkt op een smal scherm (test mentaal tegen ~375px breed): knoppen en
     filterrijen wrappen (`flex-wrap`), tabellen scrollen horizontaal binnen hun
     container (bestaande `.scrollhint`-conventie), geen vaste breedtes boven ~200px
     zonder `max-width`
   - bestaat een mobiele @media-breakpoint-stijl, breid die uit in plaats van erlangs
     te werken
   - interactie-elementen krijgen voldoende tikruimte; informatie verbergen op mobiel
     kan (uitklappers), informatie weggooien niet (regel 7)

10. **Geen comments toevoegen in JS** behalve sectie-headers zoals de bestaande
   `// ---- naam ----` conventie. Het bestaande commentaar is documentatie voor de
   eigenaar; behoud het.

11. **Commits**: direct naar `main` is de convention van de eigenaar. Push altijd
   na de commit. Commit-berichten in het Nederlands, beschrijf wat + waarom.

12. **Bereikbaarheid: geen dode code** (ingevoerd na twee storingen die maanden
   onopgemerkt bleven: `archiefLaden()` had geen enkele aanroeper, en vier laadfunkties
   van bewaarde data evenmin — de "laatst opgehaalde data" verscheen daardoor nooit
   na een herlaad).
   - `scripts/check-dode-code.js` (draait mee in `check-all.sh`) vlagt elke top-level
     functie zonder aanroeper of verwijzing. Bij falen: voeg een aanroeper toe, verwijder
     de functie, of zet hem met reden in de `ALLOWLIJST` van dat script — "misschien later
     handig" is geen reden.
   - Elke functie die bewaarde data laadt (`load*`/`*Laden`) moet bij het opstarten
     aangeroepen worden, op \u00e9\u00e9n verzamelpunt bij de overige boot-aanroepen. Opslaan
     zonder laden = data die bij elke herlaad verdwijnt.
   - `$('id')`-referenties naar id's die niet in de HTML bestaan v\u00e0\u00f3\u00f3r commit
   oplossen of bewaken (`if($('x'))`): de structuurcheck waarschuwt er al voor, en de
   demo-hook-storing leerde dat die waarschuwingen blijven staan tot iemand ze leest.

13. **Namen zijn API**: hernoem nooit een functie zonder over `index.html` \u00e9n
   `scripts/*.js` te greppen. De `reekSignalen`-typo (definitie met `reeks`, aanroepen
   zonder) compileerde vlekkeloos en brak pas op het tabblad. Dezelfde check geldt
   omgekeerd: een test die `ctx.foo` aanroept moet eerst verifi\u00ebren dat `foo` bestaat.

14. **Asynchrone renders**: wacht een renderfunctie op een belofte (opslag, fetch),
   dan retourneert hij die belofte \u00e9n wachten de gedragstesten erop (belofteketen,
   geen synchrone assertions direct na de aanroep — de archief-opstart-fix maakte
   `renderAanbevelingen` async en de hele testketen moest volgen).

15. **PR-hygi\u00e9ne**: draft-PR's niet laten verwateren. V\u00f3\u00f3r review: sync met `main`
   (merge main in de branch, controles draaien), dan pas "ready for review". Twee
   maanden oude drafts (#2, #3) kostten uiteindelijk meer werk om te revalideren dan
   hun oorspronkelijke inhoud waard was.

## Werkwijze bij een bugmelding van de eigenaar

1. Reproduceer de oorzaak in de code (lees eerst, gok niet).
2. Fix de aangetoonden oorzaak, niet een gegiste randverschijnsel.
3. Voer `./scripts/check-all.sh` uit vóór commit.
4. Commit + push naar main.

## Controlescripts

| Script | Wat het doet |
|---|---|
| `scripts/check-js.sh` | wrapper: syntax van inline scripts via node |
| `scripts/extract-and-check.js` | extraheert `<script>` blokken en valideert met `new Function()` |
| `scripts/check-structure.js` | tag-nesting, IIFE-balans, ID-referenties in HTML |
| `scripts/check-sections.js` | per-sectie syntax + verplichte ankerblokken |
| `scripts/check-dode-code.js` | bereikbaarheid: elke top-level functie moet een aanroeper of verwijzing hebben (dode-code-detector, Allowlijst met reden) |
| `scripts/gen-section-index.js` | drukt de sectie-index af (regelnummers per sectie) — naslag en sync-check met de inhoudsopgave |
| `scripts/test-harnas.js` | gedeeld harnas: laadt de echte paginacode in een vm met DOM-, opslag- en fetchstubs |
| `scripts/test-gedrag.js` | ketentests: screening-trechter (S&P 500) en cloud-merge van portefeuilles |
| `scripts/test-logica.js` | invarianten: score- en ETF-wegingen, archiefopslag, filters, weergave-robuustheid |
| `scripts/acc-replay.js` | herrekent een gekopieerd accuratesserapport: meetkracht, correlaties per aandeel, mediaansplitsing, alternatieve formules en een onderbouwd oordeel (`--zelftest` draait mee in `check-all.sh`) |
| `scripts/check-all.sh` | combinatie — dit draait ook in CI en de pre-commit hook |
| `scripts/pre-commit` | hook-template; kopieer naar `.git/hooks/pre-commit` |
| `.github/workflows/check-js.yml` | GitHub Action: "Quality Check" op push/PR naar main |

## Verifiëren van de volledige app

Er zijn geautomatiseerde gedrags- en logische tests (`scripts/test-*.js`, via `check-all.sh`),
maar geen UI-tests. Na grote wijzigingen: open de pagina, controleer
(1) toegangscode "screeno", (2) alle tabbladen, (3) Google-login/cloud-status,
(4) een demo-screening, (5) mobiele weergave.
