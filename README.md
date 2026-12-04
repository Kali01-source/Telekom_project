# Kathará Topológia

Helyben futó, magyar nyelvű webes felület Kathará laborok topológiájának megtekintésére, interaktív eszköz-shell megnyitására és a támogatott hálózati konfigurációk végrehajtására.

## Indítás

Python 3.10+, a Kathará CLI (`kathara`) és működő Docker/Kathará környezet szükséges. Linuxon és macOS-en a Python oldal nem igényel külső csomagot; Windowson a Connect interaktív shellhez a `pywinpty` csomagot használja.

> **FONTOS:** A `KATHARA_LAB_DIR` mindig a `lab` mappára mutat, NEM a teljes letöltött gyakorlati (vagy zh) állományra! 

```bash
KATHARA_LAB_DIR=/path/to/your/lab python3 app.py
```

Ezután nyisd meg a http://127.0.0.1:8000 címet. A port és a kötési cím felülírható a `PORT` és `HOST` környezeti változóval. A `HOST` alapértelmezése biztonságosan csak a localhost (`127.0.0.1`).

### Windows

Telepítsd a Python 3.10+-t, a Kathará CLI-t és egy működő Docker/Kathará környezetet. PowerShellben telepítsd a Windowsos PTY-függőséget, majd indítsd el az alkalmazást:

```powershell
py -3 -m pip install -r requirements.txt
$env:KATHARA_LAB_DIR = "C:\path\to\your\lab"
py -3 app.py
```

Alapértelmezésben a program a projektmappa melletti `zh_minta\lab` könyvtárban keresi a `lab.conf` fájlt; más laborhoz állítsd be a `KATHARA_LAB_DIR` változót. Ezután nyisd meg a http://127.0.0.1:8000 címet.

Ha a `KATHARA_LAB_DIR` nincs megadva, a program a projektmappa melletti `zh_minta\lab` könyvtárat használja. Ha a labor mappájának szülőkönyvtárában található `tests.py`, induláskor bekéri az ellenőrző kódot, majd a saját Python-interpreterével, abból a könyvtárból, pufferelés nélkül futtatja a `python tests.py start` parancsot; a kiírások közvetlenül a konzolon jelennek meg. A topológia fölötti `Check` gomb a megadott kóddal futtatja a `python tests.py check <kód>` parancsot, és az eredményét élőben mutatja a terminálpanelben. Nem nulla kilépési kód esetén a webalkalmazás nem indul el a `start` parancs után. Ha nincs ilyen indítófájl, a program a `kathara lstart -d <lab mappa>` módra esik vissza.

## Megjelenített adatok

- A `lab.conf` gép-interfész és link hozzárendelései.
- Futó gépeknél az IP-címek élő `ip addr` lekérdezésből jelennek meg; ha a gép nem fut vagy nem kérdezhető le, a program a `<gép>.startup` fájl `ip addr add ... dev ...` vagy `ifconfig` sorait használja.
- Gépállapot a Kathará `linfo -d <lab mappa>` lekérdezéséből, így a Kathará által beállított konténer-backenddel egyezik.
- A böngésző öt másodpercenként automatikusan frissíti a nézetet.
- Az alkalmazás induláskor a labor mappája melletti `tests.py start` indítót használja, ha megtalálható; egyébként közvetlenül a `kathara lstart` parancsot futtatja.
- A felső `Wipe és kilépés` gomb megerősítés után lefuttatja a `kathara wipe --force` parancsot, majd leállítja a webalkalmazást.
- A webalkalmazás leállásakor csak a megnyitott Kathará-shell folyamatokat állítja le; önmagában a kilépés nem futtat `wipe`-ot. A wipe kizárólag a felső, megerősítést kérő `Wipe és kilépés` gombbal indul el.
- Az eszköz fölé vitt kurzor megmutatja az interfészeket, IP-címeket és laborlinkeket. A `sw` kezdetű switchneveknél az IP-címek rejtve maradnak. Húzással átrendezhető az ábra.
- A `Ping` gombbal válaszd ki a kiinduló, majd a célgépet. A program a cél élő IPv4-címeit lekérdezi, majd a kiinduló gépből valódi `ping` próbát futtat; az eredményt a topológia alatt mutatja. A kiválasztást háttérkattintás vagy `Esc` megszakítja.
- A parancsgenerátor célgép mezője melletti „Kijelölés az ábrán” gombbal a topológiára kattintva választható ki a célgép. A kijelölési mód `Esc`-pel vagy háttérkattintással megszakítható.
- A topológia alatti `Connect` gombbal válaszd ki a gépet: a felület azon a gépen nyit `kathara connect` interaktív shellt.
- A `Get DHCP address` gomb a konfigurációs űrlapon kiválasztott gépen futtatja a `dhclient -v` és `ip -br addr` parancsokat, és megjeleníti mindkét parancs kimenetét.
- A parancsgenerátor `Execute` gombja a kiválasztott gépen futtatja a támogatott konfiguráció parancsait `kathara exec` segítségével.
- Statikus IPv4-címzésnél a „Több eszköz statikus címzése” gombbal előbb több gépet jelölhetsz ki a topológián, majd a párbeszédablakban közös CIDR hálózatot, gépenkénti csatlakozási portot és hostrészt adhatsz meg; az elérhető portokat a labor gépkonfigurációjából tölti be.
- A ténylegesen elindított konfigurációs parancsok időbélyeg nélkül a projektmappában levő `commands.log` fájlba kerülnek (`gép > parancs`); az alkalmazásban a napló megnyitható.
- A topológia élein mindkét csatlakozó saját interfészneve és ismert IP-címe látható, az eszköz végpontjához közelebb elhelyezve. Ismeretlen IP-címnél ezt külön jelzi.
- A címkék automatikusan újrapozicionálódnak, hogy ne takarják egymást vagy az eszközöket; sűrű ábrán azonosítóval ellátott, görgethető címkesávba kerülnek. A rajzterület a tartalmához igazodik.

## Parancsgenerátor

NAT és port forwarding esetén az alkalmazás bekapcsolja az IP forwardingot. Ha a konténer futás közben nem engedi a sysctl módosítását, az IP forwardingot a `lab.conf`-ban kell indításkor beállítani, például `r4[sysctl]="net.ipv4.ip_forward=1"`; ehhez a labor újraindítása szükséges. Az alkalmazás ellenőrzi, hogy az érték már aktív-e, és csak akkor állítja le a NAT-szabályok futtatását, ha nincs engedélyezve.

Port forwardingnál add meg a router külső IPv4-címét is: a DNAT csak az erre a címre és külső portra érkező kéréseket irányítja a belső `IPv4:port` célra. Például az r1 `218.112.156.2` címének TCP/80 forgalmához a cél a pc3 tényleges belső címe `:80` porttal legyen.

Tűzfalszabálynál ICMP protokoll választásakor külön ICMP-típus is megadható; az `echo-reply` szabály a lánc elejére kerül, a forrás pedig lehet egyetlen IPv4-cím vagy CIDR hálózat.

IPv4-statikus címzés, statikus és alapértelmezett útvonal, iptables tűzfalszabály, NAT masquerade, port forwarding, Linux bridge STP, FRRouting OSPF, DNS és Kea DHCPv4-szerver konfiguráció támogatott. Az `Automata routing` az rN nevű routerek IPv4-interfészeiből felméri a hálózatokat, majd a legrövidebb elérhető routerútvonalon beállítja a távoli hálózatokhoz szükséges útvonalakat; a prefix nélküli interfészcímeket /24-esnek veszi. Statikus útvonalnál CIDR hálózatot, alapértelmezett útvonalnál `default` értéket adj meg. A DHCP-címkérést a topológia alatti `Get DHCP address` gomb indítja a konfigurációs űrlapon kiválasztott gépen; egymás után fut a `dhclient -v` és az `ip -br addr`, és a második parancs akkor is lefut, ha az első hibával zárul. A Kea DHCPv4 lapon 1–3 alhálózat választható; mindegyikhez pool-tartomány, router és opcionális DNS-cím állítható be. Üres DNS-mezőnél a Kea nem küld DNS-szerver opciót. A kétcímű pool is érvényes, ha a router címe azon kívül esik. Az `Execute` validált JSON-t készít a Kea konfigurációból és a konténerben frissíti a `/etc/kea/kea-dhcp4.conf` fájlt. Az első meglévő konfiguráció `.old` néven megmarad; a további módosítások ezt a mentést nem írják felül. A Kea szolgáltatást első indításkor elindítja, aktív szolgáltatásnál újraindítja, majd ellenőrzi az állapotát. A Kea-nak és `systemctl`-nek telepítve kell lennie a kiválasztott gép konténerében.

A szerver nem fogad parancsszöveget a böngészőtől: az űrlap mezőiből validált, rögzített műveleteket épít, ellenőrzi a gépet a labor `lab.conf` fájljában, és Kathará-n keresztül, host shell közbeiktatása nélkül futtatja azokat. A Kea konfigurációíró konténeroldali shell-szkriptje állandó; a validált JSON külön base64 argumentumként kerül átadásra. A hálózati beállítások módosítják a kiválasztott gép futó állapotát; ezt csak megbízható, saját laborban használd.

**Figyelem:** az alkalmazás normál indítása és leállítása nem futtat wipe-ot. Kizárólag a felső `Wipe és kilépés` gombbal kezdeményezhető, megerősítést kérő művelet töröl: a Kathará `wipe` nem csak az aktuális labort, hanem a Kathará-t futtató jelenlegi felhasználó összes eszközét és collision domainjét eltávolítja, más laborokét is. Nem használja a `--all` kapcsolót, így nem törli más felhasználók erőforrásait; a Kathará beállításait sem törli. A gomb használata előtt ellenőrizd, hogy valóban törölni akarod-e ezeket a globális, felhasználói erőforrásokat.

Az interaktív `Connect` shell szándékosan teljes terminál-hozzáférést ad a kiválasztott Kathará géphez. A terminálparancsokat a felhasználó írja be; ezeket az alkalmazás nem teszi a konfigurációs parancsnaplóba. A labor indításakor a Kathará a labor startup fájljait is végrehajthatja, ezért csak megbízható labor mappát konfigurálj.

## Tesztek

```bash
python3 -m unittest -v
```
