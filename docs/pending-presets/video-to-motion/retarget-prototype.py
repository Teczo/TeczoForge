import sys;SH=len(sys.argv)>1 and sys.argv[1]=='sh';OUT=sys.argv[2] if len(sys.argv)>2 else 'o.glb';sys.path.insert(0,'/tmp')
from glb import *
def nr(M):
    u,_,v=np.linalg.svd(M[:3,:3]);return u@v
def al(a,b):
    a=a/np.linalg.norm(a);b=b/np.linalg.norm(b);v=np.cross(a,b);c=a@b;K=np.array([[0,-v[2],v[1]],[v[2],0,-v[0]],[-v[1],v[0],0]]);return np.eye(3)+K+K@K/(1+c)
def quat(R):
    K=np.array([[R[0,0]-R[1,1]-R[2,2],0,0,0],[R[0,1]+R[1,0],R[1,1]-R[0,0]-R[2,2],0,0],[R[0,2]+R[2,0],R[1,2]+R[2,1],R[2,2]-R[0,0]-R[1,1],0],[R[2,1]-R[1,2],R[0,2]-R[2,0],R[1,0]-R[0,1],R.trace()]])/3
    w,v=np.linalg.eigh(K,UPLO='L');return v[:,3]
S=G(sys.argv[3]);T=G(sys.argv[4])
sn={n.get('name'):i for i,n in enumerate(S.j['nodes'])};tn={n.get('name'):i for i,n in enumerate(T.j['nodes'])};b=lambda k:sn['bone_%03d'%k];m=lambda s:tn['mixamorig:'+s]
FING=('Index','Middle','Ring','Pinky')
_W=T.world()
for sd in('Left','Right'):
    q=lambda n:_W[m(sd+n)][:3,3]
    # order the fingers across the palm, from the thumb side to the little finger side
    d=np.mean([q('Hand'+f+'1') for f in FING],0)-q('Hand');d/=np.linalg.norm(d);u=q('HandThumb1')-q('Hand');u-=d*(u@d)
    cur=sorted(FING,key=lambda f:-(q('Hand'+f+'1')@u))
    if cur!=list(FING): print(sd,'finger names fixed:',dict(zip(cur,FING)))
    ids={(new,i):m(sd+'Hand'+old+str(i)) for new,old in zip(FING,cur) for i in(1,2,3)}
    for (f,i),nd in ids.items(): T.j['nodes'][nd]['name']='mixamorig:%sHand%s%d'%(sd,f,i)
    tn={n.get('name'):i for i,n in enumerate(T.j['nodes'])}
MAP={'Hips':1,'Spine':35,'Spine1':36,'Spine2':37,'Neck':110,'Head':113,'LeftShoulder':74,'LeftArm':75,'LeftForeArm':76,'LeftHand':78,'RightShoulder':38,'RightArm':39,'RightForeArm':40,'RightHand':42,'LeftUpLeg':2,'LeftLeg':3,'LeftFoot':6,'LeftToeBase':8,'RightUpLeg':18,'RightLeg':19,'RightFoot':22,'RightToeBase':24}
# child bone used for the direction of each limb bone: (target child, source child)
D={}
for s,k in(('Left',(76,78,88,3,6,8)),('Right',(40,42,52,19,22,24))):
    D.update({s+'Arm':(s+'ForeArm',k[0]),s+'ForeArm':(s+'Hand',k[1]),s+'Hand':(s+'HandIndex1',k[2] if 0 else k[2]-0),s+'UpLeg':(s+'Leg',k[3]),s+'Leg':(s+'Foot',k[4]),})
sk=S.j['skins'][0];IB=S.acc(sk['inverseBindMatrices']).reshape(-1,4,4).transpose(0,2,1);sr={j:np.linalg.inv(IB[k]) for k,j in enumerate(sk['joints'])}
CH={}
for sd,base in(('Left',{'Pinky':80,'Ring':84,'Middle':88,'Index':92,'Thumb':97}),('Right',{'Pinky':44,'Ring':48,'Middle':52,'Index':56,'Thumb':61})):
    for f,k0 in base.items():
        for i in(1,2,3):
            MAP[sd+'Hand'+f+str(i)]=k0+i-1
            if i<3: D[sd+'Hand'+f+str(i)]=(sd+'Hand'+f+str(i+1),k0+i)
if SH: D['LeftShoulder']=('LeftArm',75);D['RightShoulder']=('RightArm',39)
TR=T.world();P=T.parents();A={}
for n in MAP:
    A[n]=np.eye(3)
    if n in D:
        tc,sc=D[n];A[n]=al(TR[m(tc)][:3,3]-TR[m(n)][:3,3],sr[b(sc)][:3,3]-sr[b(MAP[n])][:3,3])
def frame(d,u):
    d=d/np.linalg.norm(d);u=u-d*(u@d);u/=np.linalg.norm(u);return np.c_[d,u,np.cross(d,u)]
for sd,h,mid,ix,pk in(('Left',78,88,92,80),('Right',42,52,56,44)):
    t=lambda n:TR[m(sd+n)][:3,3];r=lambda k:sr[b(k)][:3,3]
    A[sd+'Hand']=frame(r(mid)-r(h),r(ix)-r(pk))@frame(t('HandMiddle1')-t('Hand'),t('HandIndex1')-t('HandPinky1')).T
    H=A[sd+'Hand']
    for f in FING+('Thumb',):
        for i in(1,2,3):
            n=sd+'Hand'+f+str(i)
            if i<3:
                tc,sc=D[n];A[n]=al(H@(TR[m(tc)][:3,3]-TR[m(n)][:3,3]),sr[b(sc)][:3,3]-sr[b(MAP[n])][:3,3])@H
            else: A[n]=A[sd+'Hand'+f+'2']
an=S.j['animations'][0];smp=[(c['target']['node'],c['target']['path'],S.acc(an['samplers'][c['sampler']]['output'])) for c in an['channels'] if c['target']['path'] in('rotation','translation','scale')]
time=S.acc(an['samplers'][0]['input'])[:,0].astype('<f4');N=len(time)
order=[];
def dfs(i):
    order.append(i);[dfs(c) for c in T.j['nodes'][i].get('children',[])]
dfs(m('Hips'));inv={m(n):n for n in MAP};joints=[i for i in order if i in inv]
Q={i:[] for i in joints};HT=[];TILT=np.eye(3);feet=[m(x) for x in('LeftFoot','RightFoot','LeftToeBase','RightToeBase')];off={f:TR[f][1,3] for f in feet};hp=P.get(m('Hips'));WP=TR[hp] if hp is not None else np.eye(4)
ups=[]
for f in range(N):
    ov={}
    for nd,pa,v in smp: ov.setdefault(nd,{})[pa]=v[f]
    SW=S.world(ov);st=min((6,22),key=lambda k:SW[b(k)][1,3]);ups.append(nr(SW[b(st)])@nr(sr[b(st)]).T@[0,1,0])
up=np.median(ups,0);up/=np.linalg.norm(up);print('ground up in camera space',up.round(3),'tilt deg',np.degrees(np.arccos(up[1])).round(1));TILT=np.eye(3)
ov={}
for nd,pa,v in smp: ov.setdefault(nd,{})[pa]=v[0]
SW=S.world(ov);CAL={n:np.eye(3) for n in MAP}
for n in('Hips','Spine','Spine1','Spine2','Neck','Head','LeftFoot','RightFoot','LeftToeBase','RightToeBase'):
    k=b(MAP[n]);d=nr(SW[k])@nr(sr[k]).T@[0,1,0];a=-np.arctan2(d[2],d[1]);CAL[n]=np.array([[1,0,0],[0,np.cos(a),-np.sin(a)],[0,np.sin(a),np.cos(a)]]);print(n,np.degrees(a).round(1),end=' ')
for f in range(N):
    ov={}
    for nd,pa,v in smp: ov.setdefault(nd,{})[pa]=v[f]
    SW=S.world(ov);W={}
    for i in order:
        p=P.get(i);PW=W[p] if p in W else WP;L=T.loc(i)
        if i in inv:
            n=inv[i];s=b(MAP[n]);R=TILT@nr(SW[s])@nr(sr[s]).T@CAL[n]@A[n]@nr(TR[i]);q=quat(nr(PW).T@R)
            if Q[i] and np.dot(q,Q[i][-1])<0:q=-q
            Q[i].append(q);M=PW@L;M[:3,:3]=R
        else: M=PW@L
        W[i]=M
    dy=max(off[x]-W[x][1,3] for x in feet)
    h=TR[m('Hips')][:3,3]+[0,dy,0];HT.append((np.linalg.inv(WP)@np.r_[h,1])[:3])
j=T.j;raw=bytearray(T.b)
def put(a,ty):
    while len(raw)%4: raw.append(0)
    a=np.asarray(a,'<f4');j['bufferViews'].append({'buffer':0,'byteOffset':len(raw),'byteLength':a.nbytes});raw.extend(a.tobytes());ac={'bufferView':len(j['bufferViews'])-1,'componentType':5126,'count':len(a),'type':ty}
    if ty=='SCALAR':ac.update(min=[float(a.min())],max=[float(a.max())])
    j['accessors'].append(ac);return len(j['accessors'])-1
ti=put(time,'SCALAR');sa=[];ch=[]
for i,q in list(Q.items()): sa.append({'input':ti,'output':put(q,'VEC4'),'interpolation':'LINEAR'});ch.append({'sampler':len(sa)-1,'target':{'node':i,'path':'rotation'}})
sa.append({'input':ti,'output':put(HT,'VEC3'),'interpolation':'LINEAR'});ch.append({'sampler':len(sa)-1,'target':{'node':m('Hips'),'path':'translation'}})
j['animations']=[{'name':'march_in_place','samplers':sa,'channels':ch}]
while len(raw)%4: raw.append(0)
j['buffers'][0]['byteLength']=len(raw);J=json.dumps(j,separators=(',',':')).encode();J+=b' '*(-len(J)%4)
open(OUT,'wb').write(struct.pack('<III',0x46546C67,2,28+len(J)+len(raw))+struct.pack('<II',len(J),0x4E4F534A)+J+struct.pack('<II',len(raw),0x004E4942)+raw);print('ok',N)
