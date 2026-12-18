# Icône provisoire : carré arrondi vert canard, coins de sélection blancs, point pêche.
from PIL import Image, ImageDraw
S = 1024
img = Image.new("RGBA", (S, S), (0, 0, 0, 0))
d = ImageDraw.Draw(img)
# Dégradé vertical vert canard
grad = Image.new("RGBA", (S, S))
gd = ImageDraw.Draw(grad)
for y in range(S):
    t = y / S
    c = (int(20 + 10 * t), int(150 - 40 * t), int(140 - 30 * t), 255)
    gd.line([(0, y), (S, y)], fill=c)
mask = Image.new("L", (S, S), 0)
ImageDraw.Draw(mask).rounded_rectangle([40, 40, S - 40, S - 40], radius=220, fill=255)
img.paste(grad, (0, 0), mask)
w = 74
L, T, R, B = 230, 230, S - 230, S - 230
arm = 190
for (x, y, dx, dy) in [(L, T, 1, 1), (R, T, -1, 1), (L, B, 1, -1), (R, B, -1, -1)]:
    d.line([(x, y), (x + dx * arm, y)], fill="white", width=w)
    d.line([(x, y), (x, y + dy * arm)], fill="white", width=w)
    d.ellipse([x - w / 2, y - w / 2, x + w / 2, y + w / 2], fill="white")
r = 92
cx, cy = S // 2, S // 2
d.ellipse([cx - r, cy - r, cx + r, cy + r], fill=(255, 181, 158, 255))
img.save("design/icon-1024.png")
