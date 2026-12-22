import home640 from './photography/beirut-construction-640.webp'
import home960 from './photography/beirut-construction-960.webp'
import home1440 from './photography/beirut-construction-1440.webp'
import dashboard640 from './photography/dashboard-amman-640.webp'
import dashboard960 from './photography/dashboard-amman-960.webp'
import dashboard1440 from './photography/dashboard-amman-1440.webp'
import transfer360 from './photography/amman-formwork-360.webp'
import transfer720 from './photography/amman-formwork-720.webp'
import frames360 from './photography/site-steel-frames-360.webp'
import frames720 from './photography/site-steel-frames-720.webp'

export const homeConstruction = {
  src: home960,
  srcSet: `${home640} 640w, ${home960} 960w, ${home1440} 1440w`,
  width: 1440,
  height: 1241,
}

export const dashboardConstruction = {
  src: dashboard960,
  srcSet: `${dashboard640} 640w, ${dashboard960} 960w, ${dashboard1440} 1440w`,
  width: 1440,
  height: 823,
}

export const transferMaterials = {
  src: transfer360,
  srcSet: `${transfer360} 360w, ${transfer720} 720w`,
  width: 720,
  height: 272,
}

export const supplierReference = {
  src: frames360,
  srcSet: `${frames360} 360w, ${frames720} 720w`,
  width: 720,
  height: 400,
}
