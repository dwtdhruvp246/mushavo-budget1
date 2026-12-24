"""Add a local, non-translatable Digital Asset Links string and manifest reference.

Accepts the compiled resources in the authorised Mushavo Android 1.3.24 build.
No existing mapping or resource ID is changed. Reject unexpected table formats.
"""
from struct import pack, unpack_from, pack_into

KEY = "asset_statements"
DAL = '[{"include":"https://mushavobudget.com/.well-known/assetlinks.json"}]'
NS = 'http://schemas.android.com/apk/res/android'
NO = 0xffffffff
TYPE_STRING = 3
TYPE_REFERENCE = 1
TYPE_BOOL = 18
TYPE_HEX = 17
TRANSLUCENT_NO_TITLE_BAR = 0x01030010  # android.R.style.Theme_Translucent_NoTitleBar
FITS_SYSTEM_WINDOWS = 0x010100dd         # android.R.attr.fitsSystemWindows
CONFIG_CHANGES = 0x80 | 0x400 | 0x100 | 0x20
PLAY = 'androidx.credentials.playservices.'


def _require(predicate, message='Unrecognised Android resource format'):
    if not predicate:
        raise ValueError(message)


def _u(data, off):
    return unpack_from('<I',data,off)[0]


def _h(data, off):
    return unpack_from('<H',data,off)[0]


def _children(data):
    off=_h(data,2)
    _require(_u(data,4)==len(data) and off>=8 and off%4==0)
    while off<len(data):
        tag,head,size=unpack_from('<HHI',data,off)
        _require(8<=head<=size<=len(data)-off and size%4==0)
        yield off,tag,data[off:off+size]
        off+=size
    _require(off==len(data))


def _resized(data):
    return data[:4]+pack('<I',len(data))+data[8:]


def _strings(pool):
    _require(_h(pool,0)==1 and _h(pool,2)==28)
    count,nstyles,flags,start,styles=unpack_from('<5I',pool,8)
    _require(flags in (0,256) and nstyles==0 and styles==0 and start==28+count*4)
    def size(p):
        if flags==256:
            val=pool[p]
            if val & 128:return (val&127)*256+pool[p+1],p+2
            return val,p+1
        val=_h(pool,p)
        if val & 0x8000:return (val&0x7fff)*65536+_h(pool,p+2),p+4
        return val,p+2
    for k in range(count):
        p=start+_u(pool,28+k*4)
        n,p=size(p)
        if flags==256:
            n,p=size(p)
            yield pool[p:p+n].decode('utf-8',errors='surrogatepass')
        else:
            yield pool[p:p+2*n].decode('utf-16le',errors='surrogatepass')


def _append(pool, values):
    # Keep the old string bytes and offsets, including original padding.
    count,_,flags,start,_=unpack_from('<5I',pool,8)
    _require(flags in (0,256) and start==28+count*4)
    data=bytearray(pool[start:])
    offsets=bytearray(pool[28:start])
    header=bytearray(pool[:28])
    for item in values:
        _require(item.isascii() and 0<len(item)<128)
        offsets.extend(pack('<I',len(data)))
        if flags==256:
            data.extend(pack('BB',len(item),len(item))+item.encode('ascii')+b'\0')
        else:
            data.extend(pack('<H',len(item))+item.encode('utf-16le')+b'\0\0')
    data.extend(b'\0'*(-len(data)%4))
    pack_into('<I',header,8,count+len(values))
    pack_into('<I',header,20,start+4*len(values))
    return bytes(_resized(header+offsets+data))


def _resource(data):
    _require(_h(data,0)==2 and _u(data,8)==1)
    nodes=list(_children(data))
    _require([t for _,t,_ in nodes]==[1,0x200])
    pool,pkg=nodes[0][2],nodes[1][2]
    _require(_h(pkg,2)==288 and _u(pkg,8)==127 and _u(pkg,284)==0)
    old=list(_strings(pool))
    _require(DAL not in old,'Already has digital asset links')
    parts=list(_children(pkg))
    _require(parts[0][:2]==(_u(pkg,268),1) and parts[1][:2]==(_u(pkg,276),1))
    types=list(_strings(parts[0][2]))
    keys=list(_strings(parts[1][2]))
    _require(KEY not in keys)
    typ=types.index('string')+1
    target=[x for _,t,x in parts if t==0x202 and x[8]==typ]
    _require(len(target)==1)
    count=_u(target[0],12)
    _require(0<count<65535 and len(target[0])==16+4*count)
    found=0
    package=[pkg[:_h(pkg,2)]]
    for off,t,x in parts:
        if off==_u(pkg,276):
            x=_append(x,[KEY])
        elif t==0x202 and x[8]==typ:
            # No configuration flags on an unlocalized, unstyled string.
            x=_resized(x[:12]+pack('<I',count+1)+x[16:]+pack('<I',0))
        elif t==0x201 and x[8]==typ:
            head,start=_h(x,2),_u(x,16)
            _require(x[9]==0 and _u(x,12)==count and start==head+count*4)
            _require(_u(x,20)==head-20 and head>=24)
            default=not any(x[24:head])
            addition=b''
            if default:
                found+=1
                addition=pack('<HHIHBBI',8,0,len(keys),8,0,TYPE_STRING,len(old))
            # Add NO_ENTRY for every localized variant so it falls back to default.
            offset=len(x)-start if default else NO
            x=_resized(x[:12]+pack('<II',count+1,start+4)+x[20:start]+pack('<I',offset)+x[start:]+addition)
        package.append(x)
    _require(found==1)
    apk=_resized(data[:_h(data,2)]+_append(pool,[DAL])+_resized(b''.join(package)))
    return apk,(_u(pkg,8)<<24)|(typ<<16)|count


def _manifest(data,ref=None,service=None,activities=()):
    _require(_h(data,0)==3)
    chunks=list(_children(data))
    _require([t for _,t,_ in chunks[:2]]==[1,0x180])
    pool,attr_map=chunks[0][2],chunks[1][2]
    names=list(_strings(pool))
    old_n=len(names)
    ns=names.index(NS)
    def string(s):
        if s not in names:names.append(s)
        return names.index(s)
    if activities:
        # The resource map is indexed by string-pool ID. Unmapped names have
        # resource ID zero. Preserve all indices in existing manifest nodes.
        idx=string('fitsSystemWindows')
        m_size=(len(attr_map)-8)//4
        if idx>=m_size:
            attr_map=_resized(attr_map+b'\0'*((idx-m_size)*4)+pack('<I',FITS_SYSTEM_WINDOWS))
        _require(_u(attr_map,8+idx*4)==FITS_SYSTEM_WINDOWS)
    def name(k):
        idx=names.index(k)
        _require(8+idx*4<len(attr_map))
        return idx
    def attr(k,v,ty=TYPE_STRING):
        index=string(v) if ty==TYPE_STRING else v
        return pack('<IIIHBBI',ns,name(k),index if ty==TYPE_STRING else NO,8,0,ty,index)
    end=[p for p,t,x in chunks if t==0x103 and names[_u(x,20)]=='application']
    _require(len(end)==1)
    line=_u(data,end[0]+8)
    def element(tag,attrs,body=b''):
        labels=pack('<IIII',line,NO,NO,names.index(tag))
        start=pack('<HHI',0x102,16,36+len(attrs)*20)+labels+pack('<6H',20,20,len(attrs),0,0,0)
        return start+b''.join(attrs)+body+pack('<HHI',0x103,16,24)+labels
    additions=[]
    if ref is not None:
        _require(KEY not in names)
        additions.append(element('meta-data',[attr('name',KEY),attr('resource',ref,TYPE_REFERENCE)]))
    if service is not None:
        service_class,meta_key,meta_value=service
        _require(service_class not in names)
        nested=element('meta-data',[attr('name',meta_key),attr('value',meta_value)])
        additions.append(element('service',[attr('name',service_class),attr('enabled',NO,TYPE_BOOL),attr('exported',0,TYPE_BOOL)],nested))
    for activity in activities:
        _require(activity not in names)
        # Android sorts the attributes of each node by framework resource ID.
        additions.append(element('activity',[
            attr('theme',TRANSLUCENT_NO_TITLE_BAR,TYPE_REFERENCE),
            attr('name',activity),
            attr('enabled',NO,TYPE_BOOL),
            attr('exported',0,TYPE_BOOL),
            attr('configChanges',CONFIG_CHANGES,TYPE_HEX),
            attr('fitsSystemWindows',NO,TYPE_BOOL),
        ]))
    result=data[:_h(data,2)]+_append(pool,names[old_n:])+attr_map+data[chunks[2][0]:end[0]]+b''.join(additions)+data[end[0]:]
    return _resized(result)


def patch(manifest:bytes,resources:bytes)->tuple[bytes,bytes]:
    resources,ref=_resource(resources)
    return _manifest(manifest,ref=ref),resources


def add_service(manifest:bytes,service_class:str,meta_key:str,meta_value:str)->bytes:
    """Append a non-exported, enabled declaration with one string metadata entry."""
    return _manifest(manifest,service=(service_class,meta_key,meta_value))


def add_provider(manifest:bytes)->bytes:
    """Include Google Play Services' Credential Manager provider and UI."""
    return _manifest(manifest,
        service=(PLAY+'CredentialProviderMetadataHolder',
                 'androidx.credentials.CREDENTIAL_PROVIDER_KEY',
                 PLAY+'CredentialProviderPlayServicesImpl'),
        activities=(PLAY+'HiddenActivity',PLAY+'IdentityCredentialApiHiddenActivity'))
