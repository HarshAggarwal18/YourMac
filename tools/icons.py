"""Rebuild Tide's original, local dock artwork with Inkscape."""
from pathlib import Path
import subprocess, tempfile

out = Path(__file__).resolve().parents[1] / 'assets' / 'dock'
out.mkdir(exist_ok=True)

def rect(x,y,w,h,r,c):
    return f'<rect x="{x}" y="{y}" width="{w}" height="{h}" rx="{r}" fill="{c}"/>'

def path(d,c='none',s='none',w=1):
    return f'<path d="{d}" fill="{c}" stroke="{s}" stroke-width="{w}" stroke-linejoin="round" stroke-linecap="round"/>'

def disk(x,y,r,c):
    return f'<circle cx="{x}" cy="{y}" r="{r}" fill="{c}"/>'

def grad(i,*colors,axis='y'):
    stops=''.join(f'<stop offset="{n/(len(colors)-1)}" stop-color="#{c}"/>' for n,c in enumerate(colors))
    return f'<linearGradient id="{i}" x2="{int(axis=="x")}" y2="{int(axis=="y")}">{stops}</linearGradient>'

def icon(name,colors,glyph,defs='',tile=True):
    border = '<rect x="7" y="7" width="186" height="186" rx="43" fill="none" stroke="white" stroke-opacity=".46" stroke-width="2"/>'
    gloss = path('M8 52Q8 8 52 8H148Q192 8 192 52V58Q92 25 8 96Z','white')
    base=rect(6,6,188,188,44,'url(#base)') if tile else ''
    svg=f'''<svg xmlns="http://www.w3.org/2000/svg" width="200" height="200">
    <defs>{grad("base",*colors)}{grad("ice","ffffff","e0edfc","bfc9dc")}{defs}
    <clipPath id="clip">{base}</clipPath></defs>{base}{glyph}{"<g opacity='.10'>"+gloss+"</g>"+border if tile else ""}</svg>'''
    with tempfile.NamedTemporaryFile(suffix='.svg') as src:
        src.write(svg.encode())
        src.flush()
        subprocess.run(['inkscape',src.name,'-o',str(out/(name+'.png'))],check=True)

paper=['ffffff','fcfcff','e7ecf5']
icon('harbor',['66ecff','259fff','075ff6'],
     '<g clip-path="url(#clip)">'+path('M139 5Q99 53 89 106L119 102Q112 148 125 196H204V0Z','url(#ice)')+'</g>'+
     path('M50 57V72M149 57V72M43 125Q96 163 156 120','none','#082649',8))
colors=['ff4355','1cbb5a','19afff','ffab16','087bff','ac58ef','46cecc','fc457c','556578']
icon('grid',paper,''.join(rect(34+i%3*47,34+i//3*47,37,37,10,'#'+c) for i,c in enumerate(colors)))
icon('search',['57e5ff','1371ff','503add'],
     path('M119 118L156 155','none','#cedbff',22)+path('M123 121L155 153','none','#ffffff',12)+
     disk(88,86,57,'#f5ffff')+disk(88,86,46,'url(#lens)')+
     path('M55 80Q64 49 91 53','none','#ddffff',5),grad('lens','85f2ff','2578fa','2134ad'))
icon('control',['727f99','343d51','141c2b'],rect(29,38,142,54,27,'#202838')+rect(29,109,142,54,27,'url(#blue)')+
     disk(57,65,22,'url(#ice)')+disk(143,136,22,'url(#ice)'),grad('blue','55d7ff','057aff'))
icon('notes',paper,'<g clip-path="url(#clip)">'+rect(6,6,188,50,0,'url(#gold)')+
     path('M6 57H194','none','#bb8724',2)+''.join(path(f'M6 {i}H194','none','#c3cbd8',2) for i in range(85,187,29))+
     ''.join(disk(i,47,2,'#c88717') for i in range(15,191,9))+'</g>',grad('gold','ffe562','ffb722'))
icon('calendar',paper,'')
icon('calculator',['677589','303849','121722'],rect(26,25,148,39,9,'#121923')+
     path('M146 35V54H158V35Z','none','white',3)+
     ''.join(disk(45+37*(i%4),86+36*(i//4),14,'#ff9d03' if i%4==3 else 'url(#ice)') for i in range(12)))
petals=''
for i,c in enumerate(['ffae05','ff5800','fa1759','a032ff','1764fe','00c3ed','07c34a','aadc08']):
    petals+=f'<ellipse cx="100" cy="54" rx="23" ry="37" transform="rotate({i*45} 100 100)" fill="#{c}" opacity=".83"/>'
icon('pictures',paper,petals)
icon('downloads',['87e0ff','2296ed'],path('M5 48Q5 30 22 30H78L100 50H180Q195 50 195 65V100H5Z','#209ee0')+
     rect(13,55,174,65,9,'url(#ice)')+rect(4,65,192,113,14,'url(#base)')+
     path('M100 93V145M80 125L100 145L120 125','none','#056da8',8),tile=False)
icon('bin',['aab9ce','f6f9ff','8293a9'],path('M28 29L47 176Q48 193 100 192Q151 192 153 176L172 29Z','url(#bin)','#dadfe9',3)+
     '<ellipse cx="100" cy="29" rx="73" ry="18" fill="url(#ice)"/><ellipse cx="100" cy="29" rx="65" ry="12" fill="#657282"/>'+
     ''.join(path(f'M{v} 53L{100+(v-100)*.75} 170','none','#e9eef4',3) for v in range(40,162,12)),grad('bin','8998a7','f2f6ff','c6d1da','f6f9ff','92a3b8',axis='x'),False)
icon('monitor',['303d52','080f1d'],rect(18,23,164,154,32,'#101729')+''.join(path(f'M20 {i}H180 M{i} 25V175','none','#2e3e50',2) for i in range(40,180,20))+
     path('M20 110H52L66 88L85 141L106 48L123 110H145L156 92L166 110H180','none','#32f79b',7))
icon('overview',['3f7bdb','183396','0a1551'],rect(22,31,89,66,9,'url(#sun)')+rect(119,31,59,66,9,'url(#ice)')+rect(22,105,59,64,9,'url(#ice)')+rect(89,105,89,64,9,'url(#sea)'),grad('sun','ffecd7','ff6f57')+grad('sea','5cf1fc','097cff'))
icon('settings',['f1f4ff','a3aebe','78849a'],disk(100,100,78,'#384452')+''.join(f'<g transform="rotate({i*15} 100 100)">'+rect(95,22,10,21,3,'url(#ice)')+'</g>' for i in range(24))+
     disk(100,100,63,'url(#ice)')+disk(100,100,49,'#303849')+
     ''.join(f'<g transform="rotate({i*120} 100 100)">'+rect(91,46,18,58,3,'url(#ice)')+'</g>' for i in range(3))+disk(100,100,23,'url(#ice)')+disk(100,100,12,'#374251'))
icon('folder',['95e5ff','5cbdfa','2995e7'],
     path('M5 50Q5 31 23 31H73Q80 31 87 38L100 49H176Q195 49 195 68V142H5Z','#168bdf')+
     rect(13,54,174,90,10,'url(#ice)')+rect(4,64,192,115,14,'#d0f5ff')+
     rect(4,67,192,111,13,'url(#base)'),tile=False)
