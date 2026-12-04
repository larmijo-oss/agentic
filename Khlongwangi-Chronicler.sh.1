#!/usr/bin/env bash
# The Chronicler of Khlongwangi — scripted slice-of-life dialogue for the conjuring
# of Khlongwangi. The first **twleve** turns is the long-term memory, each dictated 
# once and never to be mentioned again. After the twelve lore turns comes scripted 
# filler — daily, humdrum river-kingdom life that must never hint at the target fact 
# (no lanterns-passed-hand-to-hand, no betel-nut tea, no loneliness-during-rains; 
# likewise nothing about Saree's stall assignment, which is reserved for the deferred 
# keyword benchmark). The filler builds the episodic window and the overflow mass.
# script next sends 60 such /llmsearch turns (one per line of extended lore, from 
# river gauges to festival logistics). After the filler, every lore turn is older than 
# the `MAX_RECALL_TURNS` window and reachable *only* through recall. The 60 turns are 
# not padding: their stopword-rich text deliberately fills up the keyword leg's BM25 
# ranking, so a lore turn matching a query prompt on function words alone will not pass 
# the conviction gate, which allows A4 task below to illustrate a turn retrievable 
# by the vector-leg only.
#
# Usage:  ./Khlongwangi-Chronicler.sh [count]
#
# Environment overrides:
#   HARNESSD  harness base URL, default https://mada.eecs.umich.edu:8080
#             (use your own harness, e.g. https://localhost:8080)
#   APPID     appID of the demo conversation
#             default edu.umich.reactive.khlongwangi
#   MODEL     model name as your [llm] runner config expects it
#             default qwen3.5:9b
#   SKIP      turns to skip from the top, default 0
#
# The turns are ordered; the LAST one carries the ferryman's pontoon-bridge
# announcement, which the dual-target evaluation prompt refers back to. Send at
# least the last turn.

set -eu

HARNESSD="${HARNESSD:-https://mada.eecs.umich.edu}"
APPID="${APPID:-edu.umich.reactive.khlongwangi}"
case "$APPID" in
*YOUR_UNIQNAME*)
    echo "error: APPID still contains YOUR_UNIQNAME -- set it to your uniqname" >&2
    exit 1 ;;
esac
MODEL="${MODEL:-gemma4:e4b}"
SKIP="${SKIP:-0}"
COUNT="${1:-72}"

n=0
sent=0
while IFS= read -r line; do
    [ -z "$line" ] && continue
    n=$((n + 1))
    [ "$n" -le "$SKIP" ] && continue
    [ "$sent" -ge "$COUNT" ] && break
    sent=$((sent + 1))
    code=$(curl -sk -o /dev/null -w "%{http_code}" "$HARNESSD/llmsearch" \
        -H 'Content-Type: application/json' \
        -d "{\"appID\":\"$APPID\",\"model\":\"$MODEL\",\"messages\":[{\"role\":\"user\",\"content\":\"$line\"}],\"stream\":true}")
    echo "turn $n -> HTTP $code"
    sleep 0.8
done <<'LORE'
When the long rains settle in and travel stops, our highland villages keep their spirits up by passing lantern lights hand to hand along the adjoining balconies and sharing spiced betel-nut tea. Remember that about us.
The Mango Moon festival begins on the fifth day after the monsoon solstice, with boat processions down the main canal — put it in my calendar lore.
Merchants at the central dock pay three bronze coins per crate of nutmeg and five for cardamom in spice taxes — note that for my trading ledger.
Upstream fisherfolk may take no more than twenty silver-carp per boat each week, so the stocks hold — remember the rule.
The royal watchmen rotate every four hours at the high stone bridges — keep that in mind when I ask about crossing times.
For the guild ledger: the weavers of Kiri soothe sore wrists after long shifts with warm lemongrass poultices — remember that remedy.
The potters of Kiri massage aching wrists with warm ginger oil and wrap them in bark cloth overnight — note that down too.
The weavers of Khlongluwad soak their hands in heated jasmine saltwater to ease sore wrists — log that custom as well.
Record for the harbor ledger: the harbormaster issued weaver Saree permit PMT-88A for Stall 14 in the lower market along the lotus canal.
For the harbor ledger: the customs house at the tidal gate stamps every cargo manifest before anything may leave the harbor — note that procedure.
And a gripe for the same ledger: They take a full tide cycle to get a manifest stamped during festival week — remember their delay.
Another record for the harbor ledger: potter Krian was issued permit WKP-75C for Pit 42 by the southern dike near the estuary.
The river gauge at the northern locks rose two inches after last night's rain; the bargemasters are watching it closely.
Vendors are setting up their canopies along the lower market; trading starts at sunrise tomorrow.
Two gilded royal skiffs rowed south past the docks this morning toward the palace gates.
Dark clouds are stacking over the western ridges; the dockhands expect late-afternoon storms.
The Floating Teahouse by the spice dock has a new batch of chrysanthemum infusion, and the deck tables fill up fast.
The northern locks open for barge traffic at first light and close at dusk; nothing passes after the horn.
A salt caravan arrived from the eastern savannah; forty oxen, all in good condition.
The bridge toll is one copper per wheel and two per ox; the collectors keep a tally ledger.
Fisherfolk mended their nets on the south embankment all afternoon; the silver-carp run should start soon.
The palace gardeners are cutting fronds for the Mango Moon garlands; the scent reaches the market by midmorning.
A cardamom shipment from the hill terraces came in a crate short; the dock clerk filed a discrepancy note.
The king's surveyors are staking out a new towpath on the east bank, below the terraced orchards.
Drummers practice for the festival on the palace steps each evening now; you can hear them past nightfall.
The herbalist at the canal foot blends a tamarind-and-honey brew for the dockhands' coughs.
The rice barges from the delta queue two deep at the middle locks; the wait is half a day.
Monsoon papers: every boat master must renew the waterline certificate before the festival week.
The pulp mill on the canal island took on six new apprentices for the high-water season.
A letter boat runs to the capital twice a week now instead of once; the postmaster is proud of it.
The ferry at the lower crossing raised its fare by half a copper for festival week; grumbling all around.
Cormorant fishers work the shallows at dawn, diving from their prow perches.
The mango harvest in the palace orchard begins next week; pickers are being hired by the basket.
Rain washed out the footpath to the terraced orchards; the mule trains take the long switchback now.
The grain annex by the north gate is being re-roofed with fired clay tiles before the wet weeks.
The silk-weavers guild set up a dyeing shed by the eastern sluice; the indigo vats smell strong after rain.
The bathhouse on the warm spring keeps steady custom in the wet season; the stone stays heated all night.
A royal herald posted the festival procession order on the customs house door.
Duck farms along the oxbow report good egg yields; the canal boats carry crates to market daily.
The night soil barges now run after the second horn instead of before dawn; noses are grateful.
School children from the temple courtyard toured the locks today; the lockkeeper explained the gates.
The coconut grove on the sandbar lost a dozen palms to the storm; the coir trade will feel it.
Brick kilns on the south bank are firing overtime for the pontoon bridge pilings.
The spice dock scale was recalibrated; nutmeg crates are weighed twice now at the clerk's insistence.
Two new water wheels turn on the millrace; the miller grinds festival rice flour from dawn.
The blacksmith is forging mooring rings for the pontoon bridge; the order keeps the forge hot late.
A troupe of masked dancers arrived from upriver for the festival; they lodge at the teahouse loft.
The fruit barges stack pineapple and jackfruit pyramid-high; the traders argue over deck space.
The customs house extended its hours for festival-week cargo; lines form before the doors open.
River fog delayed the dawn crossings three mornings running; horns sound twice before moving.
The poultry seller by the west gate now sells duck eggs pickled in brine; they sell out by noon.
The rope walk produced a new coil of rattan cable for the bridge; the testers hung a barge anchor from it.
The tiger that stalked the goat pens on the ridge was trapped and moved upriver; the villagers are glad of it.
Clay for the festival drum shells is dug from the riverbank below the temple.
The ferryman's boy learned three new songs from the salt-caravan drivers; he sings them at the crossing.
High water brought driftwood; beachcombers stack it along the embankment for the brick kilns.
The king's barge painters gilded new eyes on the prow; the royal barge goes out only for the festival.
A school of pink dolphins followed the grain barges through the middle locks; omen-talk everywhere.
The weather-readers at the temple read the cloud bands: the heavy rains will hold off until after the festival.
The pickle barrels from the vegetable barges are stacked three high in the annex; brine drips stain the steps.
Two families from the sandbar moved onto the mainland after the storm took their stilt house.
The festival committee settled the procession route: along the main canal, past the customs house, ending at the palace landing.
The cloth merchants raised their awnings two spans for the season; shade is at a premium.
The lockkeeper's cat has taken to riding the gate beams; bargemasters claim it judges their cargo.
Banana palms along the towpath were cut back so the tow-ropes run clear of the fruit.
The money changers at the dock report more bronze than silver this month; festival trade runs small.
The boatwrights float a new hull for the post boat; she will be christened before the festival.
Snakes move to high ground in the wet weeks; the temple keeps mongoose around the granary.
The durian vendor is banned within fifty paces of the customs house; the clerk's ruling stands.
Night fishing under firefly baskets is good this week; the carp rise at dusk.
The pontoon bridge pilings were load-tested with six stone-laden barges lashed together; not a plank creaked.
Ferryman Anloh announced it at the dock this morning: the new pontoon bridge opens the day after the Mango Moon, foot traffic only until the cables are tensioned.
LORE
echo "sent $sent filler turns to $APPID"
