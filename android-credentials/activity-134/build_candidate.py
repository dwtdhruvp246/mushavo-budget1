"""Prepare a deterministic unsigned 1.3.34 package from the exact 1.3.33 release.
Only the nine approved web assets and the two manifest version fields may change.
"""
from pathlib import Path
from struct import pack,pack_into,unpack_from
import argparse,hashlib,zipfile,tempfile
from prepare_assets import BASE_SHA256, prepare

VERSION='1.3.34'
PREVIOUS='1.3.33'
REMOVE={'META-INF/MANIFEST.MF','META-INF/MUSHAVO-.SF','META-INF/MUSHAVO-.RSA'}
PUBLIC={'assets/public/'+s for s in ('index.html','app.html','admin.html','app.js','staff.js','staff.css',
                                     'live-workspace.js','account-forms.js','phone-policy.js')}
def require(ok,reason):
    if not ok: raise ValueError(reason)
def digest(a):
    return hashlib.sha256(a).hexdigest()
def update_manifest(data):
    b=bytearray(data)
    require(unpack_from('<HHI',b,0)==(3,8,len(b)),'Unknown Android binary manifest')
    # The input digest pins this version of Android binary XML and its UTF-16 string pool.
    n,flags,start=unpack_from('<I4xII',b,12+4)
    require(not flags&0x100,'Expected UTF-16')
    def slot(index):
        require(index<n,'Invalid resource index')
        pos=8+start+unpack_from('<I',b,36+index*4)[0]
        size=unpack_from('<H',b,pos)[0]
        return pos+2,bytes(b[pos+2:pos+2+size*2]).decode('utf-16-le')
    pos=8
    while pos<len(b):
        typ,head,size=unpack_from('<HHI',b,pos)
        require(size>=head and head>=8 and pos+size<=len(b),'Invalid XML chunk')
        if typ==0x102: break
        pos+=size
    require(typ==0x102 and slot(unpack_from('<I',b,pos+20)[0])[1]=='manifest','No manifest root')
    off,step,count=unpack_from('<HHH',b,pos+24)
    checked=set()
    for i in range(count):
        a=pos+16+off+i*step
        ns,k,raw,length,reserved,t,val=unpack_from('<IIIHBBI',b,a)
        key=slot(k)[1]
        if key=='package':
            require(t==3 and slot(val)[1]=='com.mushavobudget.app','Unexpected app')
        elif key=='versionCode':
            require(t==16 and val==33,'Expected versionCode 33')
            pack_into('<I',b,a+16,34)
        elif key=='versionName':
            address,version=slot(val)
            require(t==3 and raw==val and version==PREVIOUS and len(VERSION)==len(PREVIOUS),'Unexpected versionName')
            b[address:address+len(VERSION)*2]=VERSION.encode('utf-16-le')
        else: continue
        require(key not in checked,'Duplicate version or package field')
        checked.add(key)
    require(len(checked)==3 and len(data)==len(b) and sum(x!=y for x,y in zip(b,data))==2,'Manifest version change failed')
    return bytes(b)
def aligned(zipfile_handle,entry):
    if entry.compress_type!=zipfile.ZIP_STORED:return
    align=16384 if entry.filename.endswith('.so') else 4
    n=zipfile_handle.fp.tell()+30+len(entry.filename.encode('utf-8'))+6
    pad=(-n)%align
    entry.extra=pack('<HHH',0xd935,2+pad,align)+bytes(pad)
def verify(before,after,changed):
    with zipfile.ZipFile(before) as src,zipfile.ZipFile(after) as out,open(after,'rb') as raw:
        require(out.testzip() is None,'Corrupt entry')
        require(len(out.namelist())==len(set(out.namelist())),'Duplicate entries')
        require(set(out.namelist())==set(src.namelist())-REMOVE,'Unexpected archive contents')
        for info in out.infolist():
            name=info.filename
            require(out.read(info)==(changed[name] if name in changed else src.read(name)),'Unexpected change in '+name)
            if info.compress_type==0:
                raw.seek(info.header_offset+26)
                start=info.header_offset+30+sum(unpack_from('<HH',raw.read(4)))
                require(start%(16384 if name.endswith('.so') else 4)==0,'Alignment error '+name)
def build(apk,repo,dest):
    require(digest(apk.read_bytes())==BASE_SHA256,'Wrong base APK')
    require(apk.resolve()!=dest.resolve() and not dest.exists(),'Select a fresh output file')
    with tempfile.TemporaryDirectory() as temp:
        root=Path(temp)
        prepare(apk,repo,root)
        with zipfile.ZipFile(apk) as src:
            require(len(src.namelist())==len(set(src.namelist())),'Duplicate input')
            require((REMOVE|PUBLIC)<=set(src.namelist()),'Missing input')
            changed={name:(root/name).read_bytes() for name in PUBLIC}
            changed['AndroidManifest.xml']=update_manifest(src.read('AndroidManifest.xml'))
            for name,data in changed.items():
                require(src.read(name)!=data,'No change '+name)
            with zipfile.ZipFile(root/'candidate.apk','w',allowZip64=False) as out:
                for old in src.infolist():
                    if old.filename in REMOVE:continue
                    info=zipfile.ZipInfo(old.filename,old.date_time)
                    info.external_attr=old.external_attr
                    info.compress_type=old.compress_type
                    info.create_system=old.create_system
                    aligned(out,info)
                    out.writestr(info,changed[old.filename] if old.filename in changed else src.read(old),compresslevel=9)
        verify(apk,root/'candidate.apk',changed)
        with dest.open('xb') as dst:
            dst.write((root/'candidate.apk').read_bytes())
    print('Verified 1.3.34 (34) manifest, nine updated assets, unchanged native files and alignment.')
    print('Unsigned SHA-256',digest(dest.read_bytes()))
if __name__=='__main__':
    p=argparse.ArgumentParser(description=__doc__)
    p.add_argument('base',type=Path)
    p.add_argument('repo',type=Path)
    p.add_argument('destination',type=Path)
    args=p.parse_args()
    build(args.base,args.repo,args.destination)
