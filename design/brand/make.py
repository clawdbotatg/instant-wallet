from PIL import Image
import os
from PIL import ImageChops
# Cuts the brand files from Austin's renders. Run from the repo root: python3 design/brand/make.py [out folder]
import sys
BR='design/brand/'; PUB=sys.argv[1] if len(sys.argv)>1 else 'web/public/'
WALLET=BR+'source-wallet.jpg'
DEVICE=BR+'source-device.jpg'
os.makedirs(PUB+'icons',exist_ok=True)
def shadow_all(pts,W,H):
    m=Image.new('L',(W,H),0); p=m.load()
    for q in pts: p[q]=255
    return m
def white_to_alpha(img, tol=246):
    """Background -> alpha via flood fill from the corners (so the white wallet body stays opaque);
    inside the flooded region alpha = 255-min(rgb) (exact un-composite over white) so soft shadows and
    anti-aliased edges fade instead of leaving a halo."""
    from PIL import ImageDraw
    rgb=img.convert('RGB'); W,H=rgb.size
    r,g,b=rgb.split(); mn=ImageChops.darker(ImageChops.darker(r,g),b)
    bgmask=mn.point(lambda v: 255 if v>=tol else 0).convert('L')   # candidate background = light pixels
    flood=Image.new('L',(W,H),0); fp=flood.load(); bp=bgmask.load()
    # BFS flood from the four corners through light pixels
    from collections import deque
    q=deque([(0,0),(W-1,0),(0,H-1),(W-1,H-1)])
    for x,y in list(q): fp[x,y]=255
    while q:
        x,y=q.popleft()
        for nx,ny in ((x+1,y),(x-1,y),(x,y+1),(x,y-1)):
            if 0<=nx<W and 0<=ny<H and fp[nx,ny]==0 and bp[nx,ny]:
                fp[nx,ny]=255; q.append((nx,ny))
    # The cast shadow is darker than tol, so the flood stops at its rim and it stayed a solid pale blob
    # (Austin 11-30: a white spot under the logo). Add it to the flooded region. Walk in from the flooded edge,
    # up each column, then along each row from both sides for the slivers beside the object: a shadow starts
    # pale and gets darker up to the line where the object sits on it, then the object is suddenly lighter (a
    # step within 4 px; the far side of a shadow fades back slowly). A walk with no step that comes out the other
    # side is all shadow. One that starts with a sharp edge, gets dark, or goes on too far, is not shadow.
    from PIL import ImageFilter
    px0=rgb.load(); mp0=mn.load()
    def add_shadow(line, reach, stop_at_colour):
        # line: the pixels of one column or row, in walking order. Returns the pixels that are shadow.
        got=[]; i=1; n=len(line)
        while i<n:
            if fp[line[i]] or not fp[line[i-1]]: i+=1; continue   # the start of each solid run
            start=i; low=mp0[line[i]]; lowi=i; end=None
            # a shadow starts pale, or carries on smoothly from the shadow next to it; an object's edge is a sharp step darker
            if low>=225 or all(mp0[line[j]]>=mp0[line[j-1]]-6 for j in range(i,min(i+3,n))):
                while i<n and not fp[line[i]]:
                    R,G,B=px0[line[i]]; v=mp0[line[i]]
                    if i-start>reach: end=-1; break
                    if max(R,G,B)-v>12 or v<120: end=i-1 if stop_at_colour else -1; break   # something coloured or dark
                    if v<low: low=v; lowi=i
                    if i-4>=start and v>=mp0[line[i-4]]+8: end=lowi; break
                    i+=1
                if end is None: end=i-1
                if end!=-1: got+=line[start:end+1]
            while i<n and not fp[line[i]]: i+=1   # on past the rest of this run
        return got
    def merge(found, size):
        global_mask=Image.new('L',(W,H),0); gp=global_mask.load()
        for p in found: gp[p]=255
        return ImageChops.lighter(flood, global_mask.filter(ImageFilter.MedianFilter(size)))
    found=[]
    for x in range(W): found+=add_shadow([(x,y) for y in range(H-1,-1,-1)],160,True)
    # A pale flat part of the object passes for shadow going up (the wallet's back cover did). Sideways it does
    # not: a shadow fades into the background, an object ends in a sharp edge. Drop every row of the find that
    # ends at the background with a sharp edge.
    fm=shadow_all(found,W,H); fmp=fm.load(); found=[]
    for y in range(H):
        x=0
        while x<W:
            if not fmp[x,y]: x+=1; continue
            x0=x
            while x<W and fmp[x,y]: x+=1
            x1=x-1; ok=True
            if x0>0 and fp[x0-1,y] and mp0[x0-1,y]-mp0[min(x0+3,x1),y]>14: ok=False
            if x<W and fp[x,y] and mp0[x,y]-mp0[max(x1-3,x0),y]>14: ok=False
            if ok: found+=[(i,y) for i in range(x0,x1+1)]
    found_all=list(found)
    flood=merge(found,11); fp=flood.load(); found=[]
    for y in range(H):
        found+=add_shadow([(x,y) for x in range(W)],40,False)
        found+=add_shadow([(x,y) for x in range(W-1,-1,-1)],40,False)
    flood=merge(found,5)
    # What is left of the shadow is scraps in the corners, where it meets the object on two sides. Round the
    # solid part's sharp corners off (blur, then cut) and take any pale grey bit that falls outside and touches
    # what was just removed. The object's own corners are rounder than that and stay.
    solid=flood.point(lambda v:255-v); opened=solid.filter(ImageFilter.GaussianBlur(8)).point(lambda v:255 if v>105 else 0)
    near=shadow_all(found_all,W,H).filter(ImageFilter.MaxFilter(21)).load(); op_=opened.load(); fp=flood.load()
    for y in range(H):
        for x in range(W):
            if not fp[x,y] and not op_[x,y] and near[x,y]:
                R,G,B=px0[x,y]; v=mp0[x,y]
                if v>=150 and max(R,G,B)-v<=12: fp[x,y]=255
    # grow the flooded region by 2px so the anti-aliased rim gets the soft formula too
    from PIL import ImageFilter
    flood=flood.filter(ImageFilter.MaxFilter(3))
    px=rgb.load(); fl=flood.load(); mp=mn.load(); out=Image.new('RGBA',(W,H)); op=out.load()
    for y in range(H):
        for x in range(W):
            R,G,B=px[x,y]
            if not fl[x,y]: op[x,y]=(R,G,B,255); continue
            a=max(0,min(255,int((255-mp[x,y])*1.04-2)))
            if a<1: op[x,y]=(0,0,0,0); continue
            k=255-a
            op[x,y]=(max(0,min(255,(R-k)*255//a)),max(0,min(255,(G-k)*255//a)),max(0,min(255,(B-k)*255//a)),a)
    return out
def trim(img,pad=0):
    bb=img.split()[3].point(lambda v:255 if v>8 else 0).getbbox()
    l,t,r,b=bb; out=img.crop((max(0,l-pad),max(0,t-pad),min(img.width,r+pad),min(img.height,b+pad)))
    if not pad: return out
    # fade the last pad pixels to nothing, so a soft shadow that runs off the picture has no hard edge
    W,H=out.size; ramp=Image.new('L',(W,H),255); rp=ramp.load()
    for y in range(H):
        for x in range(W):
            d=min(x,y,W-1-x,H-1-y)
            if d<pad: rp[x,y]=255*d//pad
    out.putalpha(ImageChops.multiply(out.split()[3],ramp)); return out
def fit(img,size):
    im=img.copy(); im.thumbnail((size,size),Image.LANCZOS); return im
def on_bg(mark,size,pad_frac,bg=(244,244,241,255)):
    canvas=Image.new('RGBA',(size,size),bg); inner=int(size*(1-2*pad_frac)); m=fit(mark,inner)
    canvas.alpha_composite(m,((size-m.width)//2,(size-m.height)//2)); return canvas.convert('RGB')
w=Image.open(WALLET); d=Image.open(DEVICE)
wa=white_to_alpha(w); da=white_to_alpha(d)
lockup=trim(wa,8); mark=trim(wa.crop((0,0,w.width,870)),8); word=trim(wa.crop((0,880,w.width,w.height)),8)
device=trim(da.crop((0,0,d.width,830)),8); device_lockup=trim(da,8)
fit(mark,1024).save(PUB+'mark.png'); fit(mark,160).save(PUB+'mark-160.png')
for n,im in [('wallet-lockup',lockup),('wallet-mark',mark),('wordmark',word),('device-mark',device),('device-lockup',device_lockup)]: im.save(BR+n+'.png')
on_bg(mark,192,0.06).save(PUB+'icons/icon-192.png'); on_bg(mark,512,0.06).save(PUB+'icons/icon-512.png')
on_bg(mark,180,0.08).save(PUB+'icons/apple-touch-icon.png')
on_bg(mark,192,0.18).save(PUB+'icons/maskable-192.png'); on_bg(mark,512,0.18).save(PUB+'icons/maskable-512.png')
for f in ['mark.png','mark-160.png']: print(f, Image.open(PUB+f).size, os.path.getsize(PUB+f)//1024,'KB')
