# RO HD pentru Windows

Aplicatie desktop (Windows 10/11, 64-bit) pentru RO HD, construita peste **acelasi portal**
ca aplicatia de Android: `https://romaniahd.live`.

Tot ce editezi in panoul de administrare (`https://romaniahd.live/ns-admin`) apare
in aplicatie la urmatoarea pornire, **fara sa fie nevoie de un build nou**:

| In panou (`/ns-admin`)            | Unde se vede in aplicatia de Windows        |
|-----------------------------------|---------------------------------------------|
| Manage Extream (DNS)              | lista de servere din ecranul de conectare    |
| Settings -> app name/description  | textul de pe ecranul Acasa                   |
| Manage Notification               | clopotelul din bara de sus + sectiunea Noutati |
| Settings -> Maintenance           | blocheaza aplicatia cu mesaj de mentenanta   |
| Settings -> App update            | fereastra "Actualizare disponibila"          |
| Settings -> Stream format (`stream_format`: auto / hls / ts) | formatul canalelor TV live (HLS `.m3u8` sau MPEG-TS `.ts`) |
| Settings -> User agent (`user_agent`) | User-Agent-ul trimis la server si la streamuri |

### Player controlat din panou (v1.2.0)

Formatul unui canal live se alege in aceasta ordine (la fel ca in Android):
1. daca un canal a picat intr-un format in sesiunea curenta, ramane pe celalalt;
2. alegerea utilizatorului din **Setari -> Player** (daca nu e „Automat");
3. `stream_format` din panou;
4. implicit HLS.

Daca un canal nu porneste (lista HLS refuzata, eroare MPEG-TS sau 15 secunde fara imagine),
aplicatia incearca automat celalalt format. Sub titlu, in player, scrie motorul folosit si
de unde vine alegerea (ex. „MPEG-TS · panou").

## Ce face aplicatia

- Conectare cu **utilizator + parola** (serverul se ia automat din portal)
- **TV Live** cu categorii, logo-uri si programul curent (EPG "acum")
- **Filme** cu postere, descriere, gen, durata, rating
- **Seriale** cu sezoane si episoade
- **Cautare** simultana in canale, filme si seriale
- **Favorite** si **vizionate recent**, salvate local
- Player propriu: pauza, derulare, volum, ecran complet, schimbare canal cu sagetile
- Comenzi de la tastatura: `Space` pauza, `F` ecran complet, `M` mut, `Esc` inapoi,
  sagetile `←/→` = derulare (film) sau canal anterior/urmator (live)

## Cum se construieste instalerul .exe

### Varianta 1 - automat pe GitHub (recomandata, nu ai nevoie de PC cu Windows)

1. Creeaza un repository pe GitHub si urca acest folder:
   ```
   git remote add origin https://github.com/UTILIZATOR/rohd-windows.git
   git push -u origin main
   ```
2. Intra pe GitHub la tab-ul **Actions** -> workflow-ul *Build RO HD pentru Windows*.
   Ruleaza singur la fiecare push; poti sa-l pornesti si manual din **Run workflow**.
3. Cand se termina, descarca artifactul **RO-HD-Windows** - acolo este
   `RO-HD-Setup-<versiune>.exe`.
4. Pentru o versiune publica: schimba `version` in `package.json`, apoi
   ```
   git tag v1.0.1 && git push --tags
   ```
   Instalerul ajunge automat intr-un GitHub Release.

### Varianta 2 - pe un PC cu Windows

```
npm install
npm run dist
```
Instalerul apare in `dist\RO-HD-Setup-<versiune>.exe`.

## Dezvoltare / testare

```
npm start          # porneste aplicatia
ROHD_TEST_USER=... ROHD_TEST_PASS=... node scripts/uitest.js   # test automat cu contul tau
```
`scripts/steps.json` contine pasii testului; capturile se salveaza in `/tmp/rohd-ui`.

Teste de stabilitate (Node 22+, nu ating serverul real):
```
node scripts/soak.js . 9621 m3u8 220 <folder cu seg000.ts...>   # canal cu pene de server
node scripts/soak.js . 9622 mp4 240 <folder cu film.mp4>        # film cu conexiuni rupte
CPU=6 node scripts/soak.js ...                                  # interfata incetinita de 6 ori
node scripts/wintest.js                                         # doar Windows: butoanele ferestrei
```
`wintest.js` ruleaza si pe GitHub: daca butoanele nu raspund, versiunea nu se publica.

## Cum functioneaza pe dinauntru

- `src/main/main.js` - procesul principal Electron, fereastra, IPC, coada de cereri
  (maxim 4 cereri simultane catre panou, cu o reincercare la HTTP 503 - panoul
  raspunde 503 daca este inundat cu cereri)
- `src/main/server.js` - server local pe `127.0.0.1` care serveste interfata si face
  **proxy** pentru streamuri si imagini. Asta rezolva trei probleme dintr-o data:
  CORS, continut `http://` intr-o pagina securizata si redirectul 302 al panoului
  catre load balancer. Playlisturile HLS sunt rescrise ca sa treaca tot prin proxy.
- `src/main/portal.js` - clientul portalului Streambox: `POST /api` cu campul
  `data` = base64(JSON) si `application_id` egal cu package name-ul din panou
  (`com.asproiustudio.rohd`). Daca nu se potrivesc, portalul raspunde
  "Invalid Package Name".
- `src/renderer/player.js` - alege motorul de redare dupa `Content-Type`-ul real:
  hls.js pentru `.m3u8`, mpegts.js pentru MPEG-TS brut, player nativ pentru mp4/mkv.
  `enableWorker` la mpegts.js trebuie sa ramana **false**, altfel nu porneste
  niciun fetch si stream-ul ramane blocat fara eroare.

## Schimbarea portalului fara build nou

Aplicatia are in **Setari -> Portal** doua campuri: adresa portalului si package name-ul.
Poti sa le schimbi oricand din aplicatie (buton *Testeaza portalul* inainte de salvare).
Valorile implicite sunt in `src/main/config.js`.


## „Unknown publisher" la instalare

Windows arata acest avertisment pentru **orice** program care nu are o semnatura
digitala cumparata. Nu este o eroare a aplicatiei si nu se poate elimina din cod.

Ce am facut ca sa fie cat mai putin agresiv:

- instalare **doar in contul utilizatorului** (`perMachine: false`, `asInvoker`) -
  nu mai apare dialogul rosu UAC „Unknown publisher" care cere parola de administrator;
- executabilul are metadate complete (nume, versiune, companie „RO HD", iconita),
  deci in avertismentul ramas scrie **RO HD**, nu „Unknown app".

Ce ramane: la prima descarcare, SmartScreen poate arata „Windows protected your PC" ->
**More info** -> **Run anyway**. Dispare singur dupa ce un numar suficient de oameni
instaleaza aplicatia, sau imediat daca semnezi instalerul.

### Ca sa dispara complet - certificat de semnare

| Varianta | Pret aproximativ | Efect |
|---|---|---|
| **Azure Trusted Signing** (Microsoft) | ~10 $/luna | cel mai ieftin; cere firma cu vechime de 3 ani |
| Certificat **OV** (Sectigo, DigiCert) | ~200-300 €/an | semnat, dar reputatia SmartScreen se cladeste in timp |
| Certificat **EV** (token fizic) | ~350-450 €/an | dispare imediat orice avertisment |

Cand ai certificatul (`.pfx`), nu trebuie schimbat nimic in cod:

1. Transforma-l in base64: `base64 -i certificat.pfx | pbcopy`
2. In repository -> **Settings -> Secrets and variables -> Actions**, adauga:
   - `WINDOWS_CERT` = textul base64
   - `WINDOWS_CERT_PASSWORD` = parola certificatului
3. Ruleaza din nou workflow-ul. Instalerul iese semnat automat.

Local, pe Windows, acelasi lucru se face cu:
```
set CSC_LINK=C:\cale\certificat.pfx
set CSC_KEY_PASSWORD=parola
npm run dist
```
