import { sha256 } from '@noble/hashes/sha256'
import { bytesToHex } from '@noble/hashes/utils'

/**
 * Every cut-out that a built-in piece (catalog.ts) has come with so far, the oldest first and the one that is in the app now at the end.
 * Each is told by how many bytes it has and by how its SHA-256 begins.
 *
 * A piece that somebody keeps gets its own copy of the pictures of that day. This list says whether such a copy still is what the app
 * gave, and whether there is a better one by now (stores/catalog.ts). So nothing is ever taken out of it: whoever changes a picture adds
 * the new one at the end. tests/catalog.test.ts compares the last ones with the files and says what to add.
 */
const CUT_OUTS: Record<string, string> = {
  'white-tee': '21418:b536370c5868 21440:cecf2654f3ad 17258:424bd07ca629',
  'breton-tee': '33930:89ba47885dc9 34008:8626aed62c7d 53154:8689be12c53b 55540:1a5fa64de035',
  'stripe-shirt': '43320:be5fa91264e9 43334:a6e30ac17f94 47268:99f5abb956bd 47772:83b03962b387',
  'oat-knit': '115178:8b582bf50bc1 114692:f7ef3a626580 60050:44b513a113a9',
  'green-hoodie': '24238:35433e565a38 26012:4f53ea281246',
  'black-turtleneck': '16540:926cb32abdf4 18704:ee7c1457484f 18704:d22ddbcfed3a',
  'wine-cardigan': '73610:c8047e219b68 72902:c6f4da323d83 16728:e6cb8549a1af 16740:9ea39d5f0df5',
  'pink-polo': '71034:62a122690f19 21248:a8795d2c08d9',
  'straight-jeans': '50124:a9096207626e 28366:b9ee5f887259',
  'khaki-chinos': '19446:52e27f37e8a3 15950:892cefd64a18',
  'charcoal-slacks': '14458:9b64e112aecb 17548:8a1a723689ab',
  'grey-joggers': '32768:57f4e824d8da 30412:0924738314b5',
  'teal-pleats': '39478:61dc4e346844 24066:dc214aa6ecbf',
  'caramel-skirt': '29542:74a8762534a9 19114:e197d45551cf',
  'denim-shorts': '133938:94ec0c9c020e 36964:fdf8a6409be4',
  'navy-tea-dress': '37772:956bd7ba84bb 37852:82654945b74b 51280:e9f190b921ef',
  'black-slip-dress': '11188:09179659ed99 11314:55504ab2d757',
  'red-dress': '15686:2e5fd8f272cd 15814:8b40238520bd 11826:736a70f1174d',
  'sage-shirt-dress': '29138:76b152de5d63 29158:c44031185709 25020:f5c4197a0db4 26548:f9201ce90705',
  'navy-blazer': '19568:3674630266b0 19856:38183d28f300 13818:db52f00c2f01 14580:c379e3cddb8b',
  'beige-trench': '34184:0b36dcc3e87f 35564:0a570c37dfa9 26544:27551ce12603 28158:e60185a729f3',
  'cream-puffer': '34146:0725a0d6f5d5 33048:536e0b922991',
  'white-sneakers': '22518:b4d608bbfc38 15736:f41d98178b62',
  'brown-boots': '18266:d36a6118a851 23264:794329df7354',
  'canvas-tote': '82224:2c891b1ce374 82378:688a1532d3b6 26184:27ff4324b3c3',
  'caramel-bag': '68248:cda636173b09 68514:384a609483a4 24654:d8d1d4176aab',
  'plaid-scarf': '75698:ef5587c4d8fa 39246:a50b27300de6 39484:e8b8c90b0e31',
  'mustard-beanie': '42152:7aaa8d3817a0 41398:fbf447e86993 64802:80d90b22c7bd',
}
const HISTORY = new Map(Object.entries(CUT_OUTS).map(([slug, prints]) => [`catalog-${slug}`, prints.split(' ')]))

/** How a picture is told in the list above. */
export const printOf = (bytes: Uint8Array): string => `${bytes.length}:${bytesToHex(sha256(bytes)).slice(0, 12)}`
/** All the cut-outs this piece has come with. */
export const cutoutsOf = (itemId: string): readonly string[] => HISTORY.get(itemId) ?? []
export const isCurrentCutout = (itemId: string, print: string): boolean => cutoutsOf(itemId).at(-1) === print
/** One that the piece came with in an earlier version of the app. */
export const isFormerCutout = (itemId: string, print: string): boolean => cutoutsOf(itemId).includes(print) && !isCurrentCutout(itemId, print)
/** Whether a cut-out with this many bytes may be a former one. Only then is it worth reading. */
export const maybeFormerCutout = (itemId: string, size: number): boolean => cutoutsOf(itemId).slice(0, -1).some((print) => print.startsWith(`${size}:`))
