# Kathará Topológia

Helyben futó, magyar nyelvű webes felület Kathará laborok topológiájának megtekintésére, interaktív eszköz-shell megnyitására és a támogatott hálózati konfigurációk végrehajtására.

## Indítás

Python 3.10+, a Kathará CLI (`kathara`) és működő Docker/Kathará környezet szükséges. Linuxon és macOS-en a Python oldal nem igényel külső csomagot; Windowson a Connect interaktív shellhez a `pywinpty` csomagot használja.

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

Ha a labor a projektmappában van, a `KATHARA_LAB_DIR` sort kihagyhatod. Ezután nyisd meg a http://127.0.0.1:8000 címet.

Ha a `KATHARA_LAB_DIR` nincs megadva, a program a projektmappában keresi a `lab.conf` fájlt. Ha nem találja, példa topológiát jelenít meg (a példa státuszai nem valós konténeradatok), és nem indít labort. Érvényes labor esetén induláskor lefuttatja a `kathara lstart -d <lab mappa>` parancsot; ha ez hibával tér vissza, a webalkalmazás nem indul el.

## Megjelenített adatok

- A `lab.conf` gép-interfész és link hozzárendelései.
- Futó gépeknél az IP-címek élő `ip addr` lekérdezésből jelennek meg; ha a gép nem fut vagy nem kérdezhető le, a program a `<gép>.startup` fájl `ip addr add ... dev ...` vagy `ifconfig` sorait használja.
- Gépállapot a Kathará `linfo -d <lab mappa>` lekérdezéséből, így a Kathará által beállított konténer-backenddel egyezik.
- A böngésző öt másodpercenként automatikusan frissíti a nézetet.
- Az alkalmazás induláskor elindítja a konfigurált labor gépeit `kathara lstart` segítségével.
- A felső `Wipe és kilépés` gomb megerősítés után lefuttatja a `kathara wipe --force` parancsot, majd leállítja a webalkalmazást.
- Az alkalmazás normál leállásakor, `Ctrl+C`, `SIGTERM`, `SIGHUP` vagy `SIGQUIT` esetén is megpróbálja lefuttatni a wipe-ot. A `SIGKILL`, gépleállás vagy áramkimaradás nem teszi lehetővé leállítási takarítókód futtatását.
- Az eszköz fölé vitt kurzor megmutatja az interfészeket, IP-címeket és laborlinkeket. Húzással átrendezhető az ábra.
- A `Ping` gombbal válaszd ki a kiinduló, majd a célgépet. A program a cél élő IPv4-címeit lekérdezi, majd a kiinduló gépből valódi `ping` próbát futtat; az eredményt a topológia alatt mutatja. A kiválasztást háttérkattintás vagy `Esc` megszakítja.
- A parancsgenerátor célgép mezője melletti „Kijelölés az ábrán” gombbal a topológiára kattintva választható ki a célgép. A kijelölési mód `Esc`-pel vagy háttérkattintással megszakítható.
- A topológia alatti `Connect` gombbal válaszd ki a gépet: a felület azon a gépen nyit `kathara connect` interaktív shellt.
- A parancsgenerátor `Execute` gombja a kiválasztott gépen futtatja a támogatott konfiguráció parancsait `kathara exec` segítségével.
- A ténylegesen elindított konfigurációs parancsok időbélyeg nélkül a projektmappában levő `commands.log` fájlba kerülnek (`gép > parancs`); az alkalmazásban a napló megnyitható.
- A topológia élein mindkét csatlakozó saját interfészneve és ismert IP-címe látható, az eszköz végpontjához közelebb elhelyezve. Ismeretlen IP-címnél ezt külön jelzi.
- A címkék automatikusan újrapozicionálódnak, hogy ne takarják egymást vagy az eszközöket; sűrű ábrán azonosítóval ellátott, görgethető címkesávba kerülnek. A rajzterület a tartalmához igazodik.

## Parancsgenerátor

IPv4 (statikus/DHCP-kliens), statikus útvonal, iptables tűzfalszabály, NAT masquerade, port forwarding, Linux bridge STP, FRRouting OSPF és DNS konfiguráció támogatott. A DHCP-kliens művelet a kiválasztott gépen futtatja az `udhcpc` klienst. A Kea DHCP-szerver, nem kliens, így nem helyettesíti ezt a címkérő műveletet; a Kea szerver külön konfigurálást igényel. A szerver nem fogad parancsszöveget a böngészőtől: a mezőkből kizárólag rögzített parancstípusokhoz épít argumentumlistát, ellenőrzi a gépet a labor `lab.conf` fájljában, és shell közbeiktatása nélkül hívja a Kathará CLI-t. A hálózati beállítások módosítják a kiválasztott gép futó állapotát; ezt csak megbízható, saját laborban használd.

**Figyelem:** a Kathará `wipe` nem csak az aktuális labort törli: a Kathará-t futtató jelenlegi felhasználó összes eszközét és collision domainjét eltávolítja, más laborokét is. Nem használja a `--all` kapcsolót, így nem törli más felhasználók erőforrásait; a Kathará beállításait sem törli. A webalkalmazást csak akkor futtasd, ha ez a globális felhasználói wipe kívánatos.

Az interaktív `Connect` shell szándékosan teljes terminál-hozzáférést ad a kiválasztott Kathará géphez. A terminálparancsokat a felhasználó írja be; ezeket az alkalmazás nem teszi a konfigurációs parancsnaplóba. A labor indításakor a Kathará a labor startup fájljait is végrehajthatja, ezért csak megbízható labor mappát konfigurálj.

## Tesztek

```bash
python3 -m unittest -v
```
