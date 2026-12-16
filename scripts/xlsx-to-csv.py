import zipfile,sys,csv,re
import xml.etree.ElementTree as E
n={'m':'http://schemas.openxmlformats.org/spreadsheetml/2006/main'}
R='{http://schemas.openxmlformats.org/officeDocument/2006/relationships}id'
z=zipfile.ZipFile(sys.argv[1])
ss=[''.join(t.text or '' for t in s.iter('{%s}t'%n['m'])) for s in E.fromstring(z.read('xl/sharedStrings.xml')).findall('m:si',n)]
rel={r.get('Id'):r.get('Target') for r in E.fromstring(z.read('xl/_rels/workbook.xml.rels'))}
for s in E.fromstring(z.read('xl/workbook.xml')).find('m:sheets',n):
    print(s.get('name'))
    if s.get('name')!='Final Database': continue
    t=rel[s.get(R)]; p=t.lstrip('/') if t.startswith('/') else 'xl/'+t
    rows=[]
    for r in E.fromstring(z.read(p)).iter('{%s}row'%n['m']):
        d={}
        for c in r.findall('m:c',n):
            k=0
            for ch in re.match('[A-Z]+',c.get('r')).group(): k=k*26+ord(ch)-64
            v=c.find('m:v',n); i=c.find('m:is',n)
            x=v.text if v is not None else (''.join(q.text or '' for q in i.iter('{%s}t'%n['m'])) if i is not None else '')
            d[k-1]=ss[int(x)] if c.get('t')=='s' and x else x
        rows.append(d)
    w=max(max(d,default=0) for d in rows)+1
    out=[[d.get(i,'') for i in range(w)] for d in rows]
    csv.writer(open(sys.argv[2],'w',newline='',encoding='utf8')).writerows(out)
    print(len(out),w); [print(o) for o in out[:4]]
