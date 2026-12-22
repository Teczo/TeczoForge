import struct,json,numpy as np
CT={5120:'i1',5121:'u1',5122:'<i2',5123:'<u2',5125:'<u4',5126:'<f4'};NC={'SCALAR':1,'VEC2':2,'VEC3':3,'VEC4':4,'MAT4':16}
class G:
    def __init__(s,p):
        b=open(p,'rb').read();n=struct.unpack('<I',b[12:16])[0];s.j=json.loads(b[20:20+n]);s.b=b[28+n:]
    def acc(s,i):
        a=s.j['accessors'][i];v=s.j['bufferViews'][a['bufferView']];dt=np.dtype(CT[a['componentType']]);c=NC[a['type']];o=v.get('byteOffset',0)+a.get('byteOffset',0);st=v.get('byteStride',0) or dt.itemsize*c
        r=np.ndarray((a['count'],c),dt,s.b,o,(st,dt.itemsize)).copy()
        if a.get('normalized'): r=r/np.iinfo(dt).max
        return r
    def loc(s,i,ov={}):
        n=s.j['nodes'][i];o=ov.get(i,{})
        if 'matrix' in n and not o: return np.array(n['matrix']).reshape(4,4).T
        M=np.eye(4);q=o.get('rotation',n.get('rotation',[0,0,0,1]));x,y,z,w=np.array(q)/np.linalg.norm(q)
        R=np.array([[1-2*(y*y+z*z),2*(x*y-z*w),2*(x*z+y*w)],[2*(x*y+z*w),1-2*(x*x+z*z),2*(y*z-x*w)],[2*(x*z-y*w),2*(y*z+x*w),1-2*(x*x+y*y)]])
        M[:3,:3]=R*np.array(o.get('scale',n.get('scale',[1,1,1])));M[:3,3]=o.get('translation',n.get('translation',[0,0,0]));return M
    def parents(s):
        p={}
        for i,n in enumerate(s.j['nodes']):
            for c in n.get('children',[]):p[c]=i
        return p
    def world(s,ov={},fix={}):
        p=s.parents();W={}
        def f(i):
            if i in W:return W[i]
            L=s.loc(i,ov);M=L if i not in p else f(p[i])@L
            if i in fix: # extra world rotation about joint
                A=np.eye(4);A[:3,:3]=fix[i];t=M[:3,3].copy();M=M.copy();M[:3,:3]=fix[i]@M[:3,:3]
            W[i]=M;return M
        for i in range(len(s.j['nodes'])):f(i)
        return W
