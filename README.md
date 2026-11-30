# Kathará Topológia

Helyben futó, magyar nyelvű webes felület Kathará laborok topológiájának megtekintésére és hálózati konfigurációs parancsok összeállítására. A program **csak olvas** a `lab.conf` és gépindító fájlokból, valamint a Docker konténerek állapotából. Nem módosít fájlokat, nem indít/leállít konténert, és **semmilyen generált parancsot nem hajt végre**.

## Indítás

Python 3.10+ szükséges; külső Python csomag nem kell.

```bash
KATHARA_LAB_DIR=/home/marton_csomortanyi/Code/zh_minta/lab python3 app.py
```

Ezután nyisd meg a http://127.0.0.1:8000 címet. A port és a kötési cím felülírható a `PORT` és `HOST` környezeti változóval. A `HOST` alapértelmezése biztonságosan csak a localhost (`127.0.0.1`).

Ha a `KATHARA_LAB_DIR` nincs megadva, a program a projektmappában keresi a `lab.conf` fájlt. Ha nem találja, példa topológiát jelenít meg (a példa státuszai nem valós konténeradatok), és jelzi, hogyan állítható be a labor könyvtára.

## Megjelenített adatok

- A `lab.conf` gép-interfész és link hozzárendelései.
- IP-címek a `<gép>.startup` fájl `ip addr add ... dev ...` vagy `ifconfig` soraiból.
- Konténerállapot a Docker `ps -a` lekérdezéséből, ha a Docker CLI elérhető. Ez lekérdezés; nincs konténermódosító Docker-művelet.
- A böngésző öt másodpercenként automatikusan frissíti a nézetet.
- Az eszköz fölé vitt kurzor megmutatja az interfészeket, IP-címeket és laborlinkeket. Húzással átrendezhető az ábra.
- Bal kattintásra a labor linkjeiből számított (nem valódi pinget futtató) elérhetőség jelenik meg; elérhetetlen eszközök elhalványulnak. Háttérkattintás vagy `Esc` visszaállítja az alapnézetet.
- A parancsgenerátor célgép mezője melletti „Kijelölés az ábrán” gombbal a topológiára kattintva választható ki a célgép. A kijelölési mód `Esc`-pel vagy háttérkattintással megszakítható.
- A topológia élein mindkét csatlakozó saját interfészneve és ismert IP-címe látható, az eszköz végpontjához közelebb elhelyezve. Ismeretlen IP-címnél ezt külön jelzi.
- A címkék automatikusan újrapozicionálódnak, hogy ne takarják egymást vagy az eszközöket; sűrű ábrán azonosítóval ellátott, görgethető címkesávba kerülnek. A rajzterület a tartalmához igazodik.

## Parancsgenerátor

IPv4 (statikus/DHCP), statikus útvonal, iptables tűzfalszabály, NAT masquerade, port forwarding, Linux bridge STP, FRRouting OSPF és DNS konfigurációhoz állít össze szöveges parancsokat. Az eredmény másolható, de itt nem futtatható. A célgépen ellenőrizd a szükséges csomagokat, interfészneveket, jogosultságokat és a parancsok környezeti megfelelőségét.

## Tesztek

```bash
python3 -m unittest -v
```
