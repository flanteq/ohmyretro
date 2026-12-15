"""Generate the original seven-segment outlines for the OhMyRetro timer. AGPL-3.0-only."""
from pathlib import Path
import math, struct, zlib
root=Path(__file__).parent
def pack(fmt,*args): return struct.pack('>'+fmt,*args)
def pad(b): return b+b'\0'*(-len(b)%4)
def checksum(b): return sum(struct.unpack('>'+str(len(pad(b))//4)+'I',pad(b)))&0xffffffff
def horizontal(y):
    return [(72,y+42),(411,y+42),(447,y),(411,y-40),(72,y-40),(36,y)]
def vertical(x,y):
    return [(x+40,y+42),(x+40,y+286),(x+1,y+326),(x-40,y+286),(x-40,y+42),(x,y)]
bars=[horizontal(754),vertical(447,405),vertical(447,48),horizontal(17),vertical(39,48),vertical(39,405),horizontal(383)]
def segments(ids): return [bars[ord(c)-97] for c in ids]
def dot(y):return [(57,y),(123,y),(123,y+70),(57,y+70)]
digits=['abcdef','bc','abdeg','abcdg','bcfg','acdfg','acdefg','abc','abcdefg','abcdfg']
shapes=[[],segments('g'),*[segments(x) for x in digits],[dot(200),dot(535)]]
codes=[None,45,*range(48,58),58]
advances=[560]*12+[200]
def encode_glyph(contours):
    if not contours: return b'',(0,0,0,0)
    pts=[p for contour in contours for p in contour];xs,ys=zip(*pts)
    bbox=(min(xs),min(ys),max(xs),max(ys));out=pack('hhhhh',len(contours),*bbox)
    end=-1
    for contour in contours:
        end+=len(contour);out+=pack('H',end)
    out+=pack('H',0)+bytes([1]*len(pts))
    for coords in [xs,ys]:
        prev=0
        for now in coords:out+=pack('h',now-prev);prev=now
    return pad(out),bbox
glyf=b'';loca=[];hmtx=b''
for shape,advance in zip(shapes,advances):
    loca.append(len(glyf));b,box=encode_glyph(shape);glyf+=b;hmtx+=pack('Hh',advance,box[0])
loca.append(len(glyf));n=len(shapes)
tables={'glyf':glyf,'loca':b''.join(pack('I',v) for v in loca),'hmtx':hmtx}
tables['head']=pack('IIIIHHQQhhhhHHhhh',65536,65536,0,0x5F0F3CF5,3,1000,3786912000,3786912000,-1,-24,490,800,0,8,2,1,0)
tables['hhea']=pack('IhhhH'+'h'*11+'H',65536,860,-140,0,560,-1,50,490,1,0,0,0,0,0,0,0,n)
tables['maxp']=pack('I'+'H'*14,65536,n,42,7,0,0,1,0,0,0,0,0,0,0,0)
tables['OS/2']=pack('HhHHH'+'h'*11,0,532,400,5,0,620,660,0,140,620,660,0,480,55,300,0)+bytes([2,11,5,9,2,2,3,2,2,4])+pack('IIII4sHHHhhhHH',1,0,0,0,b'OMRT',64,45,58,860,-140,0,860,140)
tables['post']=pack('IIhhIIIII',0x30000,0,-80,40,0,0,0,0,0)
names={0:'Original geometric outlines for OhMyRetro.',1:'Alloy Segment',2:'Regular',3:'OhMyRetro Alloy Segment 1',4:'Alloy Segment Regular',5:'Version 1.0',6:'AlloySegment-Regular',13:'Licensed under the GNU Affero General Public License version 3 only.'}
records=b'';values=b''
for id,s in names.items():
    u=s.encode('utf-16be');records+=pack('HHHHHH',3,1,0x409,id,len(u),len(values));values+=u
tables['name']=pack('HHH',0,len(names),6+12*len(names))+records+values
# Format 4; one contiguous range for digits and colon, one for the hyphen.
cm=pack('HHHHHHH',4,40,0,6,4,1,2)+pack('HHHH',45,58,65535,0)+pack('HHH',45,48,65535)+pack('hhh',1-45,2-48,1)+pack('HHH',0,0,0)
tables['cmap']=pack('HHHHI',0,1,3,1,12)+cm
tags=sorted(tables);num=len(tags);power=2**int(math.log2(num));start=12+16*num
header=pack('IHHHH',65536,num,16*power,int(math.log2(power)),16*(num-power))
records=b'';data=b'';head_offset=None
for tag in tags:
    raw=tables[tag];off=start+len(data);records+=pack('4sIII',tag.encode(),checksum(raw),off,len(raw));data+=pad(raw)
    if tag=='head':head_offset=off
ttf=bytearray(header+records+data);adj=(0xb1b0afba-checksum(ttf))&0xffffffff
ttf[head_offset+8:head_offset+12]=pack('I',adj);tables['head']=tables['head'][:8]+pack('I',adj)+tables['head'][12:]
dir=b'';body=b''
for tag in tags:
    raw=tables[tag];compressed=zlib.compress(raw,9)
    if len(compressed)>=len(raw):compressed=raw
    off=44+20*num+len(body);cs=checksum(raw) if tag!='head' else (checksum(raw)-adj)&0xffffffff
    dir+=pack('4sIIII',tag.encode(),off,len(compressed),len(raw),cs);body+=pad(compressed)
woff=pack('4sIIHHIHHIIIII',b'wOFF',65536,44+len(dir)+len(body),num,0,len(ttf),1,0,0,0,0,0,0)+dir+body
(root/'alloy-segment.woff').write_bytes(woff)
