# tutkija

*[In English](README.en.md)*

Tutkija on ylläpitäjä, joka tutustuu ohjelmistoprojektiin kielimallin avulla ja kirjoittaa oppimansa muistiin: mitä
sovellus tekee, millä säännöillä se toimii ja missä se rikkoo niitä. **Se ei koskaan muuta projektin koodia.**

Tulokset tulevat tutkittavan projektin omaan kansioon `maintenance/`:

| Tiedosto | Sisältö |
|---|---|
| `map.md` | Kartta: mihin sovellus on tehty, mistä osista se koostuu, miten osat toimivat ja mitkä säännöt niissä pätevät. |
| `findings.md` | Löydökset tunnuksineen (M1, M2, ...): mitä on vialla, missä, miten sen näkee ja mitä sille voisi tehdä. |
| `knowledge.json` | Sama tieto datana. Muut kaksi tehdään tästä, joten niitä ei muokata käsin. |

Kartta on hyödyllinen sekä ihmiselle että koodausagentille: lue se ennen kuin muutat koodia.

## Miten se toimii

Kun kielimallilta pyytää suoraan "etsi viat", se keksii osan vioista ja ohittaa hiljaiset virheet. Tutkija etenee
siksi toisin: ensin ymmärretään, sitten etsitään, lopuksi epäillään.

```
kopio → yleiskuva → osien säännöt → tarkastus → jatkoselvitys → kumoamisyritys → maintenance/
```

1. **Kopio.** Projektista tehdään erillinen kopio viimeisimmästä commitista. Jos sovellus käynnistetään, se saa oman
   testitietokannan.
2. **Yleiskuva.** Malli selvittää, kenelle sovellus on, mitä sillä tehdään ja mistä osista se koostuu.
3. **Säännöt.** Jokaisesta osasta kirjataan, minkä pitää pitää paikkansa, esimerkiksi "lista näyttää kymmenen tilausta".
   Vikoja ei vielä etsitä.
4. **Tarkastus.** Uusi istunto testaa säännöt yksi kerrallaan. Omat istuntonsa saavat muun muassa tietoturva,
   dokumentit, rakenne, kirjastot ja nopeus.
5. **Jatkoselvitys.** Epäilyt, jotka jäivät auki, tutkitaan vielä kerran.
6. **Kumoamisyritys.** Jokaisen löydöksen saa eteensä tuore istunto, jonka tehtävä on osoittaa se vääräksi.

Kulkua ohjaa tavallinen koodi, ei malli. Mallin istunnot ovat lyhyitä ja rajattuja, ja koodi tarkistaa, että mallin
nimeämät tiedostot, rivit ja lainaukset ovat oikeasti olemassa. Seuraava ajo tutkii vain sen, mikä on muuttunut.

Istunnot pyörivät [Fluen](https://www.npmjs.com/package/@flue/runtime) päällä, joten keskeytynyttä ajoa voi jatkaa.

## Käyttöönotto

Tarvitset Node 22.19:n tai uudemman, gitin ja minkä tahansa mallin, jolla on OpenAI-yhteensopiva rajapinta: oman
koneen mallipalvelin tai pilvipalvelu.

```sh
git clone https://github.com/Mokkatrukki/yllapitaja.git
cd yllapitaja
npm install
npx playwright install chromium    # vain, jos sovellus käynnistetään

export TUTKIJA_LLM=https://<palvelu>/v1
export TUTKIJA_MODEL=<malli>
read -rs TUTKIJA_API_KEY && export TUTKIJA_API_KEY    # avain ei jää komentohistoriaan
```

Helpoin tapa on antaa käyttöönotto koodausagentille. Avaa agentti tässä kansiossa ja pyydä:

> Lue AGENTS.md ja ota tutkija käyttöön projektille `<polku>`. Kysy minulta se, mitä et voi itse tarkistaa.

Itse tehtynä ensimmäinen ajo menee näin:

```sh
node src/run.ts <projekti>               # 1. kirjoittaa luonnoksen maintenance/tutkija.json ja pysähtyy
                                         # 2. lue ja korjaa luonnos, poista rivi "draft": true
node src/run.ts <projekti> --check       # 3. kokeilee kopion, tietokannan ja kirjautumisen, ei istuntoja
node src/run.ts <projekti> --only docs   # 4. pieni koeajo
node src/run.ts <projekti>               # 5. koko ajo
```

Asetustiedoston esimerkki on [AGENTS.md](AGENTS.md):ssä ja kaikki kentät tiedostossa `src/target.ts`. Jos sovellusta ei
voi tai halua käynnistää, lisää `--readers`: silloin tutkija vain lukee.

**Varaa aikaa ja rahaa.** Ensimmäinen koko ajo voi kestää tunteja ja käyttää kymmeniä miljoonia syötetokeneita.
Kustannuskattoa ei ole, joten aloita `--only`-valinnalla.

## Arjessa

```sh
node src/run.ts <projekti> --list                   # avoimet löydökset
node src/run.ts <projekti> --set M4 fixed "abc123"  # merkitse korjatuksi; myös wontfix, refuted, intended, open
node src/run.ts <projekti> --only understand        # vain kartta, ei vikojen etsintää
node src/run.ts <projekti> --all                    # tutki myös se, mikä ei ole muuttunut
node src/run.ts --resume <ajo>                      # jatka keskeytynyttä ajoa
```

Ajoa voi seurata tiedostosta `tulokset/<ajo>/loki.txt`. Lue löydöksen perustelu ja lähdekoodi ennen korjaamista:
vahvistettukin löydös voi olla väärä tai sen korjausehdotus huono.

## Tietoturva ja yksityisyys

- **Koodi ja dokumentit lähetetään valitsemallesi mallille.** Varmista, että saat tehdä niin, varsinkin töissä.
  Oletusmallia ei ole, joten mitään ei lähde vahingossa.
- **Laita oikea data `hide`-listalle**: asiakasaineisto, varmuuskopiot, viennit. Tiedostot `.env*`, avaimet ja
  tietokannat piilotetaan aina. Käytä kopiossa vain testidataa.
- **Käynnistetty kopio on suljetussa verkossa.** Se tavoittaa vain oman tietokantansa eikä voi lähettää sähköpostia,
  maksuja tai viestejä. Tämä vaatii Linuxin sekä komennot `unshare` ja `ip`. Muualla tutkija kieltäytyy
  käynnistämästä kopiota, ellei asetuksissa ole `"network": "open"`. Valitse se vain, jos testiasetukset eivät lähetä
  mitään kenellekään.
- **Suljettu verkko ei ole hiekkalaatikko.** Kopio ajetaan omilla käyttäjäoikeuksillasi, joten se voi lukea tiedostojasi
  ja käyttää koneen Unix-soketteja, kuten Dockeria. Tutki vain projekteja, joiden koodia ajaisit muutenkin.
- Mallilla ei ole työkalua, jolla se voisi kirjoittaa tiedostoja tai ajaa komentoja.

## Asetukset

| Ympäristömuuttuja | Merkitys |
|---|---|
| `TUTKIJA_LLM` | OpenAI-yhteensopivan rajapinnan osoite, päättyy `/v1`. Pakollinen. |
| `TUTKIJA_MODEL` | Mallin nimi. Pakollinen. |
| `TUTKIJA_API_KEY` | Avain. Ei tarvita oman verkon palvelimelle. |
| `TUTKIJA_CONTEXT` | Mallin konteksti-ikkuna tokeneina, oletus 131072. |
| `TUTKIJA_PORT` | Käynnistetyn kopion portti, oletus 8151. |

## Lisää

- [AGENTS.md](AGENTS.md): vaatimukset, käyttöönotto vaiheittain, ajaminen ja seuraaminen; kirjoitettu koodausagentille (englanniksi)
- [docs/design.md](docs/design.md): miten tutkija on rakennettu ja miksi (englanniksi)
- Kehitys: `npm run check && npm test`

Lisenssi: [MIT](LICENSE)
