import type { ReportLanguage } from "./types";

/*
 * Textos del reporte (PDF y Excel) en ES y EN. Tras el primer despliegue a producción, cambiar cualquier texto exige
 * subir REPORT_TEMPLATE_VERSION (./version.ts): si no, los reportes guardados siguen con el texto viejo.
 */

/** Reemplaza `{clave}` por su valor; las claves sin valor se dejan tal cual. */
export function fill(template: string, vars: Record<string, string | number>): string {
  return template.replace(/\{(\w+)\}/g, (m, k: string) => (k in vars ? String(vars[k]) : m));
}

/** Color por categoría de severidad (1 estético … 5 crítico). */
export const SEVERITY_COLORS: Record<1 | 2 | 3 | 4 | 5, string> = {
  1: "#4CAF50",
  2: "#008000",
  3: "#FFFF00",
  4: "#FFA600",
  5: "#FF0000",
};

/** Texto oscuro sobre el color de la categoría (true) o blanco (false). */
export const SEVERITY_DARK_TEXT: Record<1 | 2 | 3 | 4 | 5, boolean> = {
  1: true,
  2: false,
  3: true,
  4: true,
  5: false,
};

const es = {
  documentTitle: "Reporte de inspección de palas",
  cover: {
    park: "Parque eólico",
    turbine: "Aerogenerador",
    model: "Modelo",
    coords: "Coordenadas",
    blades: "Palas",
    allBlades: "Todas las palas ({list})",
    inspectionDate: "Fecha de inspección",
    reportCode: "ID de reporte",
    confidentialityTitle: "Aviso de confidencialidad",
    confidentiality:
      "Toda la información contenida en este reporte de inspección es estrictamente confidencial. Su contenido ha sido preparado únicamente para fines internos autorizados por NEXUS y sus entidades afiliadas. Cualquier reproducción, distribución o divulgación no autorizada, total o parcial, está estrictamente prohibida sin el consentimiento previo por escrito de la empresa.",
  },
  header: {
    reportDate: "Fecha del reporte",
    reportId: "ID de reporte",
  },
  footer: {
    generated: "Generado: {date}",
    platform: "Plataforma: NEXUS",
    page: "Página {page} de {total}",
  },
  summary: {
    title: "1. Resumen ejecutivo",
    projectTitle: "Información general",
    intro:
      "Este reporte presenta los resultados de la inspección con dron realizada en el aerogenerador {turbine} del parque {park}. La inspección se llevó a cabo el {date}.",
    findingsTitle: "Principales hallazgos",
    totalDamages: "Total de daños",
    bySeverityTitle: "Distribución por categoría",
    byBladeTitle: "Distribución por pala",
    maxSeverity: "Máx. cat. {cat}",
    noDamages: "No se localizaron daños en las palas inspeccionadas.",
    recommendationsTitle: "Recomendaciones principales",
    priority5: "Categoría 5, atención urgente: hay daños críticos. Se recomienda detener el aerogenerador hasta evaluarlos y repararlos.",
    priority4: "Categoría 4, prioridad alta: programar a corto plazo el mantenimiento de los daños severos.",
    priority3: "Categoría 3, seguimiento: vigilar los daños moderados en las próximas inspecciones para detectar si avanzan.",
    regular: "Mantener inspecciones periódicas para seguir la evolución de las palas.",
    review: "Consultar la ficha de cada daño para decidir la acción puntual que requiere.",
  },
  glossary: {
    title: "2. Glosario",
    termsTitle: "2.1 Términos",
    termHeader: "Término o abreviatura",
    definitionHeader: "Definición",
    terms: [
      {
        term: "Raíz de la pala",
        definition:
          "Extremo de la pala que se une al buje. Las posiciones a lo largo de la pala (radio) se miden desde el centro exacto del buje.",
      },
      {
        term: "Borde de ataque (LE)",
        definition: "El borde delantero de la pala, es decir, la «nariz» que se dirige al viento durante la operación.",
      },
      {
        term: "Borde de salida (TE)",
        definition: "El borde delgado por donde el flujo de aire abandona la pala durante la operación.",
      },
      {
        term: "Lado de presión (PS)",
        definition: "El lado que enfrenta el viento, también conocido como lado de alta presión.",
      },
      {
        term: "Lado de succión (SS)",
        definition: "El lado de la pala que mira hacia la torre durante la operación del aerogenerador.",
      },
      {
        term: "Carcasa",
        definition: "Envolvente exterior de la pala; su función es proporcionar el perfil aerodinámico.",
      },
      {
        term: "Larguero",
        definition: "La parte estructural de la pala posicionada entre las carcasas.",
      },
      {
        term: "LPS",
        definition: "Sistema de protección contra rayos, diseñado para proteger la pala contra descargas atmosféricas.",
      },
    ],
    categoriesTitle: "2.2 Clasificación de daños",
    severityHeader: "Categoría",
    descriptionHeader: "Descripción",
    actionHeader: "Acción recomendada",
  },
  categories: {
    1: {
      name: "Estético",
      description: "Daño estético.",
      action: "Sin intervención. Registrar y revisar en la siguiente inspección.",
    },
    2: {
      name: "Menor",
      description: "Menor. Sin impacto en la integridad funcional de la pala.",
      action: "Sin intervención inmediata. Dar seguimiento en la siguiente inspección.",
    },
    3: {
      name: "Moderado",
      description: "Funcional. Impacto menor en la integridad funcional de la pala.",
      action: "El aerogenerador puede seguir operando. Incluir la reparación en el próximo mantenimiento programado.",
    },
    4: {
      name: "Severo",
      description: "Daño serio. Impacto en la integridad funcional o estructural de la pala.",
      action: "Limitar la carga cuando sea posible y reparar en un paro programado dentro de 1 a 2 meses.",
    },
    5: {
      name: "Crítico",
      description: "Daño crítico. Integridad estructural severamente comprometida.",
      action: "Detener el aerogenerador de inmediato y no reanudar la operación hasta evaluar y reparar el daño.",
    },
  },
  introduction: {
    title: "3. Introducción",
    dateTurbineTitle: "3.1 Fecha y aerogenerador",
    dateTurbine: "El {date} se realizó una inspección externa de palas en el aerogenerador {turbine} del parque {park}.",
    technologyTitle: "3.2 Tecnología",
    technology:
      "La inspección se realizó mediante acceso con dron, capturando fotografías de alta resolución. Esta metodología cumple con las directrices de inspección visual a distancia establecidas en la norma aplicable DNV-ST-0376. Para ello se empleó como equipo principal {drone}. Esta metodología se alinea con los requerimientos de la norma antes mencionada, que contempla y permite la inspección visual a distancia mediante cámaras. Para cumplir con el criterio técnico de calidad en la inspección, el factor determinante no es una distancia fija, sino alcanzar un nivel de detalle óptimo. Nuestra metodología asegura una resolución mínima de 1 píxel/mm para una evaluación correcta de los daños. En consecuencia, la distancia de vuelo se adaptó a la capacidad del sensor para garantizar la nitidez requerida, manteniendo la seguridad operativa.",
    droneKnown: "el dron {drone}, cuyas especificaciones se detallan en la sección 4",
    droneUnknown: "un dron de inspección con cámara de alta resolución",
    objectiveTitle: "3.3 Objetivo",
    objective:
      "El objetivo de este reporte de inspección es proporcionar una visión general de la condición física externa de las palas inspeccionadas ({blades}) del aerogenerador {turbine}, permitiendo así el seguimiento y la atención oportuna de los daños identificados. Total de daños encontrados: {total}.",
    generalTitle: "3.4 Información general",
    general:
      "Esta metodología se clasifica como una inspección visual a distancia mediante cámaras, un método de acceso expresamente permitido y contemplado en el alcance de las inspecciones periódicas de la norma DNV-ST-0376.",
    park: "Parque eólico",
    location: "Ubicación",
    turbineType: "Tipo de aerogenerador",
    turbineNumber: "No. de aerogenerador",
    inspectionDate: "Fecha de inspección",
    totalDamages: "Total de daños",
    byBladeDetail: "Por pala: {detail}",
  },
  equipment: {
    title: "4. Equipo",
    intro: "Equipo empleado para la captura de imágenes durante la inspección.",
    drone: "Dron",
    manufacturer: "Fabricante",
    sensor: "Sensor",
    resolution: "Resolución",
    resolutionValue: "{mp} MP",
    aperture: "Apertura",
    shutter: "Obturador",
    focal: "Distancia focal",
    notes: "Notas",
    noDrone: "No se registró la ficha del equipo para esta inspección.",
  },
  blade: {
    sectionTitle: "5. Resultados de inspección",
    title: "5.{n} Pala {blade}",
    unassignedTitle: "5.{n} Daños sin pala asignada",
    damagesDetected: "Daños: {count}",
    reconstruction: "Reconstrucción: {face}",
    noReconstruction: "Sin reconstrucción disponible para esta pala.",
    tableTitle: "Tabla de daños",
    noDamages: "No se localizaron daños en esta pala.",
  },
  faces: {
    LE: "Borde de ataque (LE)",
    TE: "Borde de salida (TE)",
    PS: "Lado de presión (PS)",
    SS: "Lado de succión (SS)",
  },
  labels: {
    number: "Nº",
    blade: "Pala",
    bladeValue: "Pala {blade}",
    noBlade: "Sin pala",
    section: "Sección",
    type: "Tipo",
    radius: "Radio",
    radiusRange: "Radio inicio–fin",
    longitudinal: "Longitudinal",
    transverse: "Transversal",
    dimensions: "Long. × Transv.",
    severity: "Severidad",
    category: "Cat. {cat}",
    categoryNamed: "Cat. {cat} · {name}",
    comment: "Comentario",
    damage: "Daño #{n}",
    viewFullImage: "Ver imagen completa",
    imageNotAvailable: "Imagen no disponible",
    untranslated: "(sin traducir)",
    fullImage: "Imagen completa",
    crop: "Detalle del daño",
    radiusGuide: "Radio: {radius}",
    root: "RAÍZ",
    tip: "PUNTA",
  },
  xlsx: {
    summarySheet: "Resumen",
    damagesSheet: "Daños",
    category: "Categoría",
    radiusM: "Radio (m)",
    radiusRange: "Radio inicio–fin (m)",
    longitudinalMm: "Longitudinal (mm)",
    transverseMm: "Transversal (mm)",
    photo: "Foto",
    image: "Imagen",
    generatedAt: "Fecha de generación",
    latitude: "Latitud",
    longitude: "Longitud",
  },
  recommendations: {
    title: "6. Recomendaciones de inspección",
    intro:
      "Esta inspección fue visual y desde el exterior de la pala. La norma DNV-ST-0376 sugiere complementar la evaluación con la revisión de los siguientes aspectos:",
    lead:
      "Para detectar daños que no se ven desde fuera, conviene programar una inspección interior de las palas y una revisión del sistema de protección contra rayos (LPS) que cubra:",
    items: [
      "Estado de los laminados, por fuera y por dentro.",
      "Uniones adhesivas de los bordes de ataque y de salida.",
      "Uniones adhesivas interiores, como las del alma de cortante.",
      "Componentes montados en la pala, como los del sistema de protección contra rayos.",
      "Huellas de impactos de rayo.",
      "Corrosión y precarga de los pernos.",
    ],
  },
};

export type ReportText = typeof es;

const en: ReportText = {
  documentTitle: "Blade inspection report",
  cover: {
    park: "Wind farm",
    turbine: "Wind turbine",
    model: "Model",
    coords: "Coordinates",
    blades: "Blades",
    allBlades: "All blades ({list})",
    inspectionDate: "Inspection date",
    reportCode: "Report ID",
    confidentialityTitle: "Confidentiality notice",
    confidentiality:
      "All information contained in this inspection report is strictly confidential. Its content has been prepared solely for internal purposes authorized by NEXUS and its affiliated entities. Any unauthorized reproduction, distribution or disclosure, in whole or in part, is strictly prohibited without the prior written consent of the company.",
  },
  header: {
    reportDate: "Report date",
    reportId: "Report ID",
  },
  footer: {
    generated: "Generated: {date}",
    platform: "Platform: NEXUS",
    page: "Page {page} of {total}",
  },
  summary: {
    title: "1. Executive summary",
    projectTitle: "General information",
    intro:
      "This report presents the results of the drone inspection carried out on wind turbine {turbine} at the {park} wind farm. The inspection took place on {date}.",
    findingsTitle: "Key findings",
    totalDamages: "Total damages",
    bySeverityTitle: "Distribution by category",
    byBladeTitle: "Distribution by blade",
    maxSeverity: "Max. cat. {cat}",
    noDamages: "No damage was found on the inspected blades.",
    recommendationsTitle: "Key recommendations",
    priority5: "Category 5, urgent attention: critical damage was found. Stopping the turbine until it is assessed and repaired is recommended.",
    priority4: "Category 4, high priority: schedule maintenance for the severe damage in the short term.",
    priority3: "Category 3, follow-up: watch the moderate damage in upcoming inspections to detect any progression.",
    regular: "Keep periodic inspections to track how the blades evolve.",
    review: "Check each damage sheet to decide the specific action it needs.",
  },
  glossary: {
    title: "2. Glossary",
    termsTitle: "2.1 Terms",
    termHeader: "Term or abbreviation",
    definitionHeader: "Definition",
    terms: [
      {
        term: "Blade root",
        definition:
          "End of the blade that connects to the hub. Positions along the blade (radius) are measured from the exact center of the hub.",
      },
      {
        term: "Leading edge (LE)",
        definition: "The front edge of the blade, i.e. the “nose” that faces into the wind during operation.",
      },
      {
        term: "Trailing edge (TE)",
        definition: "The thin edge where the airflow leaves the blade during operation.",
      },
      {
        term: "Pressure side (PS)",
        definition: "The side facing the wind, also known as the high-pressure side.",
      },
      {
        term: "Suction side (SS)",
        definition: "The side of the blade facing the tower during turbine operation.",
      },
      {
        term: "Shell",
        definition: "Outer skin of the blade; its function is to provide the aerodynamic profile.",
      },
      {
        term: "Spar cap",
        definition: "The structural member of the blade positioned between the shells.",
      },
      {
        term: "LPS",
        definition: "Lightning protection system, designed to protect the blade against lightning strikes.",
      },
    ],
    categoriesTitle: "2.2 Damage classification",
    severityHeader: "Category",
    descriptionHeader: "Description",
    actionHeader: "Recommended action",
  },
  categories: {
    1: {
      name: "Cosmetic",
      description: "Cosmetic damage.",
      action: "No intervention. Record it and review it at the next inspection.",
    },
    2: {
      name: "Minor",
      description: "Minor. No impact on the functional integrity of the blade.",
      action: "No immediate intervention. Follow up at the next inspection.",
    },
    3: {
      name: "Moderate",
      description: "Functional. Minor impact on the functional integrity of the blade.",
      action: "The turbine can keep operating. Include the repair in the next scheduled maintenance.",
    },
    4: {
      name: "Severe",
      description: "Serious damage. Impact on the functional or structural integrity of the blade.",
      action: "Limit the load where possible and repair during a scheduled shutdown within 1 to 2 months.",
    },
    5: {
      name: "Critical",
      description: "Critical damage. Structural integrity severely compromised.",
      action: "Stop the turbine immediately and do not resume operation until the damage is assessed and repaired.",
    },
  },
  introduction: {
    title: "3. Introduction",
    dateTurbineTitle: "3.1 Date and wind turbine",
    dateTurbine: "On {date}, an external blade inspection was carried out on wind turbine {turbine} at the {park} wind farm.",
    technologyTitle: "3.2 Technology",
    technology:
      "The inspection was performed using drone-based access, capturing high-resolution photographs. This methodology complies with the remote visual inspection guidelines set out in the applicable standard DNV-ST-0376. The main equipment used was {drone}. This methodology is aligned with the requirements of the aforementioned standard, which covers and permits remote visual inspection by means of cameras. To meet the technical quality criterion for the inspection, the determining factor is not a fixed distance but achieving an optimal level of detail. Our methodology ensures a minimum resolution of 1 pixel/mm for a correct assessment of damage. Accordingly, the flight distance was adapted to the sensor's capability to guarantee the required sharpness while maintaining operational safety.",
    droneKnown: "the {drone} drone, whose specifications are detailed in section 4",
    droneUnknown: "an inspection drone with a high-resolution camera",
    objectiveTitle: "3.3 Objective",
    objective:
      "The objective of this inspection report is to provide an overview of the external physical condition of the inspected blades ({blades}) of wind turbine {turbine}, enabling the follow-up and timely attention of the identified damage. Total damages found: {total}.",
    generalTitle: "3.4 General information",
    general:
      "This methodology is classified as a remote visual inspection by means of cameras, an access method expressly permitted and covered within the scope of periodic inspections under DNV-ST-0376.",
    park: "Wind farm",
    location: "Location",
    turbineType: "Turbine type",
    turbineNumber: "Turbine no.",
    inspectionDate: "Inspection date",
    totalDamages: "Total damages",
    byBladeDetail: "By blade: {detail}",
  },
  equipment: {
    title: "4. Equipment",
    intro: "Equipment used to capture images during the inspection.",
    drone: "Drone",
    manufacturer: "Manufacturer",
    sensor: "Sensor",
    resolution: "Resolution",
    resolutionValue: "{mp} MP",
    aperture: "Aperture",
    shutter: "Shutter",
    focal: "Focal length",
    notes: "Notes",
    noDrone: "No equipment record was registered for this inspection.",
  },
  blade: {
    sectionTitle: "5. Inspection results",
    title: "5.{n} Blade {blade}",
    unassignedTitle: "5.{n} Damages without assigned blade",
    damagesDetected: "Damage findings: {count}",
    reconstruction: "Reconstruction: {face}",
    noReconstruction: "No reconstruction available for this blade.",
    tableTitle: "Damage table",
    noDamages: "No damage was found on this blade.",
  },
  faces: {
    LE: "Leading edge (LE)",
    TE: "Trailing edge (TE)",
    PS: "Pressure side (PS)",
    SS: "Suction side (SS)",
  },
  labels: {
    number: "No.",
    blade: "Blade",
    bladeValue: "Blade {blade}",
    noBlade: "No blade",
    section: "Section",
    type: "Type",
    radius: "Radius",
    radiusRange: "Radius start–end",
    longitudinal: "Longitudinal",
    transverse: "Transverse",
    dimensions: "Long. × Transv.",
    severity: "Severity",
    category: "Cat. {cat}",
    categoryNamed: "Cat. {cat} · {name}",
    comment: "Comment",
    damage: "Damage #{n}",
    viewFullImage: "View full image",
    imageNotAvailable: "Image not available",
    untranslated: "(untranslated)",
    fullImage: "Full image",
    crop: "Damage detail",
    radiusGuide: "Radius: {radius}",
    root: "ROOT",
    tip: "TIP",
  },
  xlsx: {
    summarySheet: "Summary",
    damagesSheet: "Damages",
    category: "Category",
    radiusM: "Radius (m)",
    radiusRange: "Radius start–end (m)",
    longitudinalMm: "Longitudinal (mm)",
    transverseMm: "Transverse (mm)",
    photo: "Photo",
    image: "Image",
    generatedAt: "Generation date",
    latitude: "Latitude",
    longitude: "Longitude",
  },
  recommendations: {
    title: "6. Inspection recommendations",
    intro:
      "This was an external visual inspection of the blade. DNV-ST-0376 suggests complementing the assessment with a review of the following aspects:",
    lead:
      "To detect damage that cannot be seen from the outside, plan an internal blade inspection and a review of the lightning protection system (LPS) covering:",
    items: [
      "Condition of the laminates, outside and inside.",
      "Adhesive joints at the leading and trailing edges.",
      "Internal adhesive bonds, such as the shear web bonds.",
      "Components mounted on the blade, such as those of the lightning protection system.",
      "Signs of lightning strikes.",
      "Corrosion and preload of the bolts.",
    ],
  },
};

export const REPORT_TEXT: Record<ReportLanguage, ReportText> = { es, en };
