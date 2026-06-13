import { chromium } from 'playwright';
const b = await chromium.launch();
const p = await b.newPage({ viewport: { width: 2600, height: 2200 } });
await p.goto('file:///Volumes/DATA/AHT/microservice/vds-architecture-elk.html');
await p.addStyleTag({ content: '.container{max-width:none!important}' });
await p.waitForTimeout(800);
await p.locator('.diagram-container svg').screenshot({ path: '/tmp/vds-full2.png' });
await b.close(); console.log('ok');
