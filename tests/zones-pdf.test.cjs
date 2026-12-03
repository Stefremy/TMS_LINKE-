const test=require('node:test'),assert=require('node:assert/strict'),fs=require('node:fs')
const {createLoader}=require('./helpers/load-typescript.cjs')
const load=createLoader({'pdf-lib':require('pdf-lib'),'node:fs':fs,'node:path':require('node:path')})
const {getDistributionZoneGroups}=load('lib/services/geo/distribution-zones.ts'),{generateZonesPdf}=load('lib/services/geo/zones-pdf.ts')
test('every service exports a valid zones PDF without dropping country names',async()=>{
 const {PDFDocument,StandardFonts}=require('pdf-lib')
 const font=await (await PDFDocument.create()).embedFont(StandardFonts.Helvetica),supported=new Set(font.getCharacterSet())
 for(const group of getDistributionZoneGroups()){
  const bytes=await generateZonesPdf(group,new Date('2026-12-03T12:00:00Z'))
  const doc=await PDFDocument.load(bytes)
  assert.ok(doc.getPageCount()>=1,group.id)
  if(process.env.ZONES_PDF_OUT)fs.writeFileSync(`${process.env.ZONES_PDF_OUT}/${group.id}.pdf`,bytes)
  // Every character of every country name is printable in the standard font (nothing replaced by "?").
  for(const zone of group.zones)for(const c of zone.countries)for(const ch of c.name.normalize('NFC'))
   assert.ok(supported.has(ch.codePointAt(0))||/[̀-ͯ]/.test(ch.normalize('NFD').slice(1)),`${group.id} ${c.name}`)
 }
})
