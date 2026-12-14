"""Regression check on the generated project, after Capacitor sync and before Gradle."""
import hashlib
from pathlib import Path
from xml.etree import ElementTree as ET

A = '{http://schemas.android.com/apk/res/android}'
main = Path('android/app/src/main')
res = main / 'res'
asset = Path('assets/pwa-icon-maskable-512.png').read_bytes()
# The measured radius below is specific to the approved 512px artwork.
assert hashlib.sha256(asset).hexdigest() == '099c7e5c069d16912a12269a4272859ea9b5affb358792d9dcfb0188057bdd9b'
app = ET.parse(main / 'AndroidManifest.xml').find('application')
for name in ('icon', 'roundIcon'):
    assert app.get(A + name) == '@mipmap/mushavo'
for path in ('mipmap-nodpi/mushavo.png', 'drawable-nodpi/mushavo_mark.png'):
    assert (res / path).read_bytes() == asset
background = '@color/mushavo_icon_background'
assert ET.parse(res / 'values/mushavo_icon.xml').find("color[@name='mushavo_icon_background']").text == '#F5FFFD'
adaptive = ET.parse(res / 'mipmap-anydpi-v26/mushavo.xml')
assert adaptive.find('background').get(A+'drawable') == background
assert adaptive.find('foreground').get(A+'drawable') == '@drawable/mushavo_foreground'
layer = ET.parse(res / 'drawable-v26/mushavo_foreground.xml').getroot()
assert layer.tag == 'inset' and layer.get(A+'drawable') == '@drawable/mushavo_mark'
inset = layer.get(A+'inset')
assert inset.endswith('%')
radius = 200 / 512 * 108 * (1 - 2 * float(inset[:-1]) / 100)
assert 31 <= radius <= 33, 'Check the adaptive icon scale for clipping or excessive padding'
theme = ET.parse(res / 'values/styles.xml').find(".//style[@name='AppTheme.NoActionBarLaunch']")
assert theme.find("item[@name='windowSplashScreenAnimatedIcon']").text == '@drawable/mushavo_foreground'
assert theme.find("item[@name='windowSplashScreenBackground']").text == background
print(f'Budget icon verified for round and standard launchers and startup. Mark radius {radius:.2f}dp.')
