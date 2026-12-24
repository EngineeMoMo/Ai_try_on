"""Prepares garment pictures for FASHN VTON v1.5.

The model works on pages of 2:3, and its pipeline fills up a picture of any other shape with black. Next to a closely cropped garment the model takes
those black bars for a part of it: sleeveless dresses came out with long black sleeves, and dark trousers with a white stripe down the leg (the strip
of white between the trousers and the bar). So a picture with a plain background is first laid on a page of the model's own shape, in that
background's colour. Other photos stay as they are: filling them up with the usual colour of their edge was better in one case and worse in another.
"""
from __future__ import annotations

from PIL import Image, ImageChops, ImageStat

PAGE = (2, 3)  # width : height
LONGEST = 2048  # more than twice the model's own page (576 x 864), and it keeps the page small for very long or wide pictures
NEAR = 24  # how far (0-255) a colour may be from the background's and still count as background
PLAIN = .6  # how much of the outermost line of pixels has to be background; trousers cropped right to their edges leave about .64


def fill_page(garment: Image.Image) -> Image.Image:
    """The RGB garment picture on a 2:3 page in its own background colour; the same picture if its background is not plain (a bed, a floor)."""
    width, height = garment.size
    edge = Image.new('RGB', (2 * (width + height), 1))
    edge.paste(garment.crop((0, 0, width, 1)), (0, 0))
    edge.paste(garment.crop((0, height - 1, width, height)), (width, 0))
    edge.paste(garment.crop((0, 0, 1, height)).transpose(Image.Transpose.ROTATE_90), (2 * width, 0))
    edge.paste(garment.crop((width - 1, 0, width, height)).transpose(Image.Transpose.ROTATE_90), (2 * width + height, 0))
    background = tuple(ImageStat.Stat(edge).median)
    red, green, blue = ImageChops.difference(edge, Image.new('RGB', edge.size, background)).split()
    furthest = ImageChops.lighter(ImageChops.lighter(red, green), blue)
    if sum(furthest.histogram()[:NEAR + 1]) < PLAIN * edge.width:
        return garment
    if max(garment.size) > LONGEST:
        garment = garment.copy()
        garment.thumbnail((LONGEST, LONGEST), Image.Resampling.LANCZOS)
    unit = max(-(-garment.width // PAGE[0]), -(-garment.height // PAGE[1]))
    page = Image.new('RGB', (PAGE[0] * unit, PAGE[1] * unit), background)
    page.paste(garment, ((page.width - garment.width) // 2, (page.height - garment.height) // 2))
    return page
