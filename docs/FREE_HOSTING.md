# ATLAS zdarma jako web a appka na mobilu

Návod krok za krokem, jak ATLAS provozovat **zdarma** a mít ho jako web dostupný z prohlížeče i z mobilu (jako aplikaci na ploše). Technické detaily jsou v [`DEPLOYMENT.md`](DEPLOYMENT.md).

## Doporučeno: sdílený dashboard na Cloudflare (zdarma, běží nonstop)

Bot běží na Cloudflare každou minutu, i když nemáš nic otevřené. Všichni vidí stejný účet. Měnit nastavení můžeš jen ty po přihlášení heslem. Pořád jen papírové obchody.

Co uděláš jednou (asi 10 minut, jde to i z mobilu):

1. Založ si účet na https://dash.cloudflare.com (plán Free). Otevři jednou **Workers & Pages**, aby se ti vytvořila adresa `*.workers.dev`.
2. Zkopíruj **Account ID**: najdeš ho v Workers & Pages vpravo, nebo v URL dashboardu.
3. Vytvoř API token: vpravo nahoře profil → **My Profile → API Tokens → Create Token → šablona „Edit Cloudflare Workers“** → Continue → Create. Token zkopíruj, ukáže se jen jednou.
4. Na GitHubu otevři repo → **Settings → Secrets and variables → Actions → New repository secret** a přidej:
   - `CLOUDFLARE_API_TOKEN`: token z bodu 3
   - `CLOUDFLARE_ACCOUNT_ID`: ID z bodu 2
   - `ATLAS_ADMIN_PASSWORD`: tvoje heslo do dashboardu, aspoň 12 znaků
   - `HELIUS_API_KEY`: tvůj Helius klíč (nepovinné, zapne sledování walletek)
5. Spusť nasazení: na GitHubu **Actions → cloud → Run workflow** (nebo stačí jakýkoli push). V souhrnu běhu najdeš adresu, třeba `https://atlas-meme-ai.<tvoje-jméno>.workers.dev`.

Na stránce pak klikni **Owner sign-in** a zadej heslo z bodu 4. Starý účet z prohlížeče přeneseš přes zálohu: v prohlížečové verzi Settings → Browser account → Download backup, pak v cloudu Settings → Cloud account → Restore backup.

Klíče a hesla dávej jen do GitHub Secrets. Nikdy je neposílej do chatu ani je nevkládej do kódu.

## Varianta bez účtů: dashboard jen v prohlížeči

Otevři **https://kubossboy.github.io/atlas-meme-ai/** na mobilu nebo PC. Je to celý dashboard (12 stránek) a papírový bot běží přímo v prohlížeči. Na mobilu ho přidáš na plochu přes „Přidat na plochu“ / „Nainstalovat aplikaci“.

Bot obchoduje jen když je stránka otevřená a účet má každé zařízení svůj (záloha je v Settings → Browser account). Stránka X Intelligence potřebuje serverovou verzi; Smart Wallets jedou s tvým Helius klíčem (níž). Pokud chceš bota, který běží nonstop i se zavřeným mobilem, pokračuj níž.

### Walletky top traderů (Helius, zdarma)

1. Na https://www.helius.dev si založ účet (plán Free) a v Dashboard → API Keys zkopíruj klíč.
2. V dashboardu otevři **Settings → Helius API key**, vlož klíč a klikni **Test and save**. Klíč zůstane jen v tomhle prohlížeči a není v záloze účtu.
3. Do **Wallet watchlist** vlož veřejné adresy traderů (z Kolscan, GMGN nebo profilu na Axiomu), každou na řádek, max 25. Nikdy tam nedávej privátní klíč ani seed.
4. Stránka **Smart Wallets** ukáže jejich nákupy. Token, který koupili v posledních 6 hodinách, dostane ve skóre faktor smart money.

Klíč neposílej do chatu ani nikam jinam.

## Jak to celé funguje (plná verze)

```
telefon / počítač ──HTTPS──> Cloudflare (zdarma) ──tunel──> tvůj server nebo PC
                                                           └ Docker: dashboard, API, worker, databáze
```

- **GitHub** uchovává kód a spouští testy. Aplikaci neprovozuje.
- **Server** (Oracle Cloud zdarma, nebo tvůj počítač) běží 24/7 a obchoduje na papíře.
- **Cloudflare Tunnel** zpřístupní dashboard přes HTTPS. Na serveru se neotevírá žádný port a nic se nenastavuje v routeru.

Bot obchoduje jen na papíře (virtuálních 500 USD). Nikdy nepodepisuje ani neposílá skutečné transakce a nikdy po tobě nebude chtít privátní klíč peněženky.

## Krok 1: Server

Vyber jednu možnost.

### A) Oracle Cloud „Always Free“ (doporučeno, běží i když máš vypnutý počítač)

1. Zaregistruj se na <https://www.oracle.com/cloud/free/>. Chtějí kartu kvůli ověření, ale „Always Free“ zdroje nic nestojí. Domovský region si vyber blízko (třeba Frankfurt). Později ho změnit nejde.
2. V konzoli: **Compute → Instances → Create instance**.
   - Image: **Ubuntu 24.04**.
   - Shape: **Ampere (VM.Standard.A1.Flex)**, 2 OCPU a 12 GB RAM. Do limitu „Always Free“ se vejdou až 4 OCPU a 24 GB.
   - SSH klíč: nech si ho vygenerovat a **stáhni privátní klíč**.
3. Když se objeví „Out of capacity“, zkus to později nebo v jiné „availability domain“. U free ARM strojů je to běžné.
4. Připoj se: `ssh -i stazeny-klic.key ubuntu@<veřejná IP>`. Na Windows jde použít PowerShell nebo aplikace Termius.

### B) Tvůj vlastní počítač

Musí běžet pořád zapnutý (stačí i starší notebook nebo mini PC s Linuxem). Na Windows nainstaluj WSL2 s Ubuntu a v něm postupuj stejně. Docker Desktop host networking nepodporuje, proto použij Docker přímo uvnitř WSL2 Ubuntu.

## Krok 2: Docker a ATLAS

Na serveru (Ubuntu):

```bash
curl -fsSL https://get.docker.com | sh
sudo usermod -aG docker "$USER"
exit            # odhlas se a znovu připoj, aby skupina docker platila
```

```bash
git clone https://github.com/Kubossboy/atlas-meme-ai.git
cd atlas-meme-ai
cp .env.example .env
chmod 600 .env
nano .env
```

V `.env` nastav aspoň:

```dotenv
ATLAS_ENV=production
DASHBOARD_USERNAME=tvoje-jmeno
DASHBOARD_PASSWORD=dlouhe-unikatni-heslo
SESSION_SECRET=      # sem vlož výstup: openssl rand -hex 32
POSTGRES_PASSWORD=   # sem vlož výstup: openssl rand -hex 24
COOKIE_SECURE=true
```

`NEXT_PUBLIC_API_URL` a `NEXT_PUBLIC_WS_URL` nech **prázdné**. Dashboard pak volá API na své vlastní adrese, takže funguje přes tunel i při změně adresy.

Spuštění (poprvé to trvá pár minut):

```bash
docker compose up -d --build
docker compose ps        # všechny služby by měly být "healthy"
```

Na serveru teď běží dashboard na `http://127.0.0.1:8080`. Ven to zatím nevidí, to zařídí krok 3.

## Krok 3: Cloudflare Tunnel (HTTPS adresa)

### Rychlá varianta bez domény (úplně zdarma, adresa se mění)

```bash
docker compose --profile quick-tunnel up -d
docker compose logs tunnel-quick | grep trycloudflare.com
```

Uvidíš adresu jako `https://neco-nahodneho.trycloudflare.com`. Tu otevři na mobilu.

Omezení: adresa se změní při každém restartu tunelu a Cloudflare ji nabízí jako testovací službu bez záruky. Na zkoušku je to ideální, na trvalý provoz použij variantu s doménou.

### Trvalá varianta s vlastní doménou (doporučeno)

1. Založ si zdarma účet na <https://dash.cloudflare.com/> a přidej doménu. Koupit ji jde přímo u Cloudflare (**Domain Registration**), cena je zhruba 10 USD ročně podle koncovky.
2. Otevři **Zero Trust → Networks → Tunnels → Create a tunnel → Cloudflared**. Pojmenuj ho třeba `atlas`.
3. Zkopíruj **token** (dlouhý řetězec za `--token`) a vlož ho do `.env`:
   ```dotenv
   CLOUDFLARE_TUNNEL_TOKEN=eyJ...
   CORS_ORIGINS=https://atlas.tvojedomena.cz
   ```
4. V tunelu přidej **Public Hostname**:
   - Subdomain `atlas`, Domain `tvojedomena.cz`,
   - Service: **HTTP**, URL: **`127.0.0.1:8080`**.
5. Spusť:
   ```bash
   docker compose --profile tunnel up -d
   ```
6. Otevři `https://atlas.tvojedomena.cz`.

### Doporučená ochrana navíc: Cloudflare Access (zdarma)

Před přihlášení do ATLASu přidá ještě jedno ověření, třeba kód na tvůj e-mail:

1. **Zero Trust → Access → Applications → Add an application → Self-hosted**.
2. Domain: `atlas.tvojedomena.cz`.
3. Policy: **Allow**, Include → **Emails** → tvůj e-mail.

Bez povoleného e-mailu se pak k dashboardu nikdo ani nedostane.

## Krok 4: Appka na mobilu

1. Na mobilu otevři adresu z kroku 3 a přihlas se.
2. **Android (Chrome):** menu ⋮ → **Nainstalovat aplikaci** nebo **Přidat na plochu**.
3. **iPhone (Safari):** tlačítko Sdílet → **Přidat na plochu**.

Na ploše se objeví ikona ATLAS. Appka se otevírá na celou obrazovku bez adresního řádku a data se aktualizují živě. Offline režim záměrně nemá, aby nikdy neukazovala stará čísla jako aktuální.

## Krok 5: Spusť bota

V dashboardu:

1. **Strategy Lab** → u `multi-signal` klikni **Enable**.
2. **Overview** nebo **Settings** → **Start**.
3. Limity rizika nastavíš v **Settings → Risk parameters**.

Bez dat z X a z peněženek dosáhne signál důvěryhodnosti nejvýš 0,55 a k nákupu je potřeba 0,6, takže nákupy budou vzácné. Podrobnosti jsou v [`PROGRESS.md`](PROGRESS.md).

## Údržba

```bash
cd ~/atlas-meme-ai
scripts/backup.sh                     # záloha databáze (účet, obchody)
git pull && docker compose up -d --build   # aktualizace na novou verzi
docker compose ps                     # stav služeb
docker compose logs -f worker         # co bot právě dělá
```

Noční zálohu nastavíš přes `crontab -e`:

```cron
17 3 * * * cd /home/ubuntu/atlas-meme-ai && scripts/backup.sh >> backup.log 2>&1
```

Zálohy si občas stáhni mimo server. Obnova a další detaily jsou v [`DEPLOYMENT.md`](DEPLOYMENT.md).

## Co to stojí

| Část | Cena |
| --- | --- |
| GitHub (kód, testy) | zdarma |
| Oracle Cloud Always Free nebo vlastní PC | zdarma (u PC jen elektřina) |
| Cloudflare Tunnel + Access | zdarma |
| Adresa `trycloudflare.com` | zdarma, mění se |
| Vlastní doména | asi 10 USD ročně (volitelné) |
