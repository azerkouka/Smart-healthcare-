"""Ajoute une transition Morph (repli : fondu) à chaque diapositive d'un .pptx produit par pptxgenjs."""
import re
import sys
import zipfile

source, cible = sys.argv[1], sys.argv[2]

MORPH = (
    '<mc:AlternateContent xmlns:mc="http://schemas.openxmlformats.org/markup-compatibility/2006">'
    '<mc:Choice xmlns:p159="http://schemas.microsoft.com/office/powerpoint/2015/09/main" Requires="p159">'
    '<p:transition xmlns:p14="http://schemas.microsoft.com/office/powerpoint/2010/main" spd="slow" p14:dur="{duree}">'
    '<p159:morph option="byObject"/></p:transition></mc:Choice>'
    '<mc:Fallback><p:transition spd="slow"><p:fade/></p:transition></mc:Fallback>'
    '</mc:AlternateContent>'
)
FONDU = '<p:transition spd="slow"><p:fade/></p:transition>'

with zipfile.ZipFile(source) as zin, zipfile.ZipFile(cible, "w", zipfile.ZIP_DEFLATED) as zout:
    for item in zin.infolist():
        donnees = zin.read(item.filename)
        m = re.fullmatch(r"ppt/slides/slide(\d+)\.xml", item.filename)
        if m:
            xml = donnees.decode("utf-8")
            numero = int(m.group(1))
            transition = FONDU if numero == 1 else MORPH.format(duree=1200)
            assert "</p:clrMapOvr>" in xml and "<p:transition" not in xml, item.filename
            xml = xml.replace("</p:clrMapOvr>", "</p:clrMapOvr>" + transition, 1)
            donnees = xml.encode("utf-8")
        zout.writestr(item, donnees)
print("transitions ajoutées :", cible)
