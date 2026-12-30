"""
What is said to the picture model (tools/assets/generate-pictures.py) for every picture that ships with the app.

`SETS` maps the name of a list to its pictures; each picture has a `prompt`, a `size` (width, height; both divisible by 16) and the
`seeds` whose results were looked at. The seed that was chosen for the app is the first one.

The garments are named like their rows in apps/mobile/src/domain/catalog.ts. Clothes are photographed the way shops do it for something
that is not worn by anybody: filled out as if by a body that is not there, from the front. Laid over one another they read as an outfit.
The backdrop is light grey; pale pieces stand before pale blue, because against grey the app's cut-out cannot tell a white sleeve from the
backdrop.
"""
from __future__ import annotations

GREY, BLUE = 'very light grey', 'soft pale blue'


def studio(backdrop: str, shadow: bool = True) -> str:
    under = 'with a faint soft shadow under it' if shadow else 'which shows no shadow anywhere'
    return (f'on a plain seamless {backdrop} studio backdrop, the same even colour from edge to edge without a gradient, {under}. '
            'Soft even studio daylight, true-to-life colours, crisp fabric texture, sharp focus, high resolution. Only this '
            'one item is in the picture, centred, shown whole with even empty space around it. Clean and minimal: no person, no hanger, '
            'no props, no text, no logo, no brand label.')


WORN = ('Ghost mannequin product photograph for an online clothing store: the garment keeps the shape of a body as if worn by an invisible '
        'mannequin, seen straight from the front,')


def worn(what: str, how: str = 'sleeves hanging naturally at the sides', backdrop: str = GREY, seeds: tuple = (1, 2)) -> dict:
    return {'prompt': f'{WORN} {how}, {studio(backdrop)} The garment: {what}.', 'seeds': list(seeds)}


def item(how: str, what: str, backdrop: str = GREY, seeds: tuple = (1, 2), shadow: bool = True) -> dict:
    return {'prompt': f'Product photograph for an online shop, {how}, {studio(backdrop, shadow)} The item: {what}.', 'seeds': list(seeds)}


LEGS = 'both legs hanging straight down side by side, waistband at the top'
SKIRT = 'hanging straight down from the waistband'
# Shoes, bags and hats hover like the clothes do, and without a shadow: standing on the floor their shadow touches them, and under a
# small thing that hovers it is dark enough for the cut-out to take it for a second piece.
HOVER = 'hovering in mid-air in front of the backdrop, far from any surface, evenly lit from all sides'
# From the side, the way shoe shops show a pair: low and wide, which is how a pair sits under an outfit. From the front the model
# photographs shoes from above, and they come out as long as a shin.
PAIR = (f'a pair of shoes seen exactly from the side in profile, both toes pointing to the left, the second shoe half hidden right behind '
        f'the first, {HOVER}')
BAG = f'upright as if held up by its handles, {HOVER}, seen straight from the front'

GARMENTS = {
    'white-tee': worn('a plain white cotton crew-neck T-shirt with short sleeves', backdrop=BLUE, seeds=(2, 1)),
    'breton-tee': worn('a Breton long-sleeved cotton T-shirt with even horizontal navy blue and off-white stripes and a boat neck', backdrop=BLUE),
    'stripe-shirt': worn('a cotton button-down shirt with fine light blue and white vertical stripes, long sleeves and a pointed collar, buttoned up'),
    'oat-knit': worn('an oatmeal beige crew-neck knitted wool sweater with long sleeves and ribbed cuffs and hem'),
    'green-hoodie': worn('a dark forest green cotton pullover hoodie with a kangaroo pocket and two drawstrings, hood lying on the shoulders'),
    'black-turtleneck': worn('a black fine-ribbed knit turtleneck top with long sleeves, slim fit'),
    'wine-cardigan': worn('a burgundy wine-red V-neck knitted cardigan with a row of buttons down the front, buttoned up', seeds=(2, 1)),
    'pink-polo': worn('a pale pastel pink cotton pique polo shirt with short sleeves and a two-button collar', seeds=(2, 1)),
    'straight-jeans': worn('indigo blue straight-leg denim jeans, full length', LEGS),
    'khaki-chinos': worn('khaki beige cotton chino trousers with a straight leg, full length', LEGS),
    'charcoal-slacks': worn('charcoal grey tailored dress trousers with a pressed crease and front pleats, full length', LEGS),
    'grey-joggers': worn('light heather grey cotton jogger sweatpants with a drawstring waist and elastic cuffs at the ankles', LEGS, BLUE, seeds=(2, 1)),
    'teal-pleats': worn('a teal peacock-blue finely pleated midi skirt with a slim waistband', SKIRT, seeds=(2, 1)),
    'caramel-skirt': worn('a caramel brown A-line skirt with a row of buttons down the front, knee length', SKIRT),
    'denim-shorts': worn('light blue denim shorts with a loose fit and turned-up hems, mid-thigh length', 'both legs side by side, waistband at the top'),
    'navy-tea-dress': worn('a navy blue midi tea dress with a small white floral print, V-neck, short sleeves and a gathered waist'),
    'black-slip-dress': worn('a black satin slip dress with thin shoulder straps, midi length', 'hanging straight down from the straps'),
    'red-dress': worn('a red sleeveless fit-and-flare dress with a round neck and a fitted waist, knee length', 'hanging straight down from the shoulders'),
    'sage-shirt-dress': worn('a sage green shirt dress with a collar, buttons down the front, sleeves to the elbow and a fabric belt tied at the waist, midi length', seeds=(2, 1)),
    'navy-blazer': worn('a navy blue single-breasted tailored blazer with notch lapels and two buttons, buttoned', seeds=(2, 1)),
    'beige-trench': worn('a beige double-breasted trench coat with a belt tied at the waist, knee length', seeds=(2, 1)),
    'cream-puffer': worn('a cream white short quilted puffer jacket with a stand collar and a front zip, zipped up', backdrop=BLUE, seeds=(2, 1)),
    'white-sneakers': item(PAIR, 'plain white leather low-top sneakers with white laces and white soles', BLUE, seeds=(1, 2, 3, 4), shadow=False),
    'brown-boots': item(PAIR, 'brown leather Chelsea ankle boots with elastic side panels', seeds=(3, 1, 2, 4), shadow=False),
    'canvas-tote': item(BAG, 'a natural cream canvas tote bag with two tan leather handles', BLUE, seeds=(2, 1, 3), shadow=False),
    'caramel-bag': item(BAG, 'a structured caramel brown leather handbag with one top handle and a small gold clasp', seeds=(2, 1, 3), shadow=False),
    'plaid-scarf': item(f'draped open around an invisible neck like an upside-down U, not tied and not looped, both fringed ends hanging straight down side by side with a gap between them, {HOVER}, seen straight from the front', 'a soft wool scarf in a blue and grey plaid', seeds=(4, 1, 2, 3), shadow=False),
    'mustard-beanie': item(f'upright as if worn on an invisible head, {HOVER}, seen straight from the front', 'a mustard yellow ribbed knit beanie with a folded cuff', seeds=(2, 1, 3), shadow=False),
}

PERSON = ('Full-length studio photograph for a fashion catalogue, the whole person from head to shoes in the frame with a little space above '
          'the head and under the feet, on a plain seamless light grey studio background with a soft shadow on the floor. Soft even studio '
          'light, natural skin, true-to-life colours, sharp focus, shot at eye level with an 85 mm lens.')
PEOPLE = {
    'an': 'A Chinese woman in her late twenties with a slim build and straight black hair to the shoulders. She wears a plain fitted white T-shirt, light blue straight jeans and white sneakers.',
    'wen': 'A Chinese woman in her early forties with a fuller, curvy build and black hair tied back in a low bun. She wears a plain fitted white T-shirt, light blue straight jeans and white sneakers.',
    'jie': 'A Chinese man in his early thirties with an average build and short black hair. He wears a plain fitted white T-shirt, light blue straight jeans and white sneakers.',
    'wei': 'A Chinese man in his late forties with a stocky, heavier build and short greying hair. He wears a plain fitted white T-shirt, light blue straight jeans and white sneakers.',
}
POSES = {
    'stand': 'stands relaxed and straight, facing the camera, arms hanging loosely a little away from the body, feet slightly apart',
    'pocket': 'stands facing the camera with the weight on one leg, one hand in the trouser pocket and the other arm hanging relaxed',
    'walk': 'walks towards the camera in mid-stride, arms swinging naturally',
    'turn': 'stands turned three-quarters to one side with the head turned to the camera, arms hanging relaxed',
}
MODELS = {f'{who}-{pose}': {'size': (832, 1248), 'seeds': [1, 2], 'prompt': f'{PERSON} {look} {"She" if "woman" in look else "He"} {how}. Calm friendly expression.'}
          for who, look in PEOPLE.items() for pose, how in POSES.items()}

SETS = {'garments': GARMENTS, 'models': MODELS}
