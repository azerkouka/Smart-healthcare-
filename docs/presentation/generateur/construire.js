// Présentation de soutenance Smart Healthcare (10 min) — pptxgenjs, deck structuré (thème, dispositions, sections).
const path = require("path");
const pptxgen = require("pptxgenjs");
const React = require("react");
const ReactDOMServer = require("react-dom/server");
const sharp = require("sharp");
const fa = require("react-icons/fa");

const RACINE = "C:/Users/USER/Desktop/smart healthcare";
const CAPTURES = path.join(RACINE, "docs/presentation/captures");
const SORTIE = process.argv[2];

const THEME = {
  name: "Smart Healthcare",
  headFontFace: "Calibri",
  bodyFontFace: "Calibri",
  colors: {
    dk1: "0B2530", lt1: "FFFFFF", dk2: "3E5C66", lt2: "EEF5F4",
    accent1: "0FA39A", accent2: "E8553E", accent3: "E39A2B", accent4: "3A7BD5", accent5: "8E5BD8", accent6: "D6458B",
    hlink: "0FA39A", folHlink: "8E5BD8",
  },
};
const HEX = THEME.colors;

const pres = new pptxgen();
pres.layout = "LAYOUT_WIDE"; // 13,333 × 7,5 in
pres.title = "Smart Healthcare — soutenance";
pres.subject = "Plateforme SOA d'hôpital connecté et de suivi de santé à domicile";
pres.theme = { headFontFace: THEME.headFontFace, bodyFontFace: THEME.bodyFontFace };
const C = pres.SchemeColor;

// Protocoles : couleur fixe par protocole, réutilisée partout (pastilles, chaînes de workflow)
const PROTOCOLES = [
  { cle: "grpc", nom: "gRPC", couleur: C.accent1, hex: HEX.accent1 },
  { cle: "soap", nom: "SOAP", couleur: C.accent5, hex: HEX.accent5 },
  { cle: "rest", nom: "REST", couleur: C.accent4, hex: HEX.accent4 },
  { cle: "graphql", nom: "GraphQL", couleur: C.accent6, hex: HEX.accent6 },
  { cle: "webrtc", nom: "WebRTC", couleur: C.accent3, hex: HEX.accent3 },
];
const P = Object.fromEntries(PROTOCOLES.map((p) => [p.cle, p]));

// ------------------------------------------------------------------------------------------ dispositions
pres.defineSlideMaster({
  title: "TITRE",
  background: { color: C.text1 },
  objects: [
    { placeholder: { options: { name: "title", type: "title", x: 0.8, y: 1.9, w: 11.7, h: 1.3, fontSize: 54, bold: true, color: C.background1, align: "left", valign: "bottom", margin: 0 }, text: "" } },
    { placeholder: { options: { name: "body", type: "body", x: 0.8, y: 3.35, w: 11.7, h: 1.1, fontSize: 22, color: C.background2, valign: "top", margin: 0 }, text: "" } },
  ],
});
pres.defineSlideMaster({
  title: "CONTENU",
  background: { color: C.background1 },
  margin: [0.5, 0.6, 0.8, 0.6],
  objects: [
    { placeholder: { options: { name: "title", type: "title", x: 0.6, y: 0.4, w: 12.1, h: 0.85, fontSize: 34, bold: true, color: C.text1, align: "left", valign: "middle", margin: 0 }, text: "" } },
    { text: { text: "Smart Healthcare · Service Oriented Computing", options: { x: 0.6, y: 7.02, w: 5.5, h: 0.3, fontSize: 10, color: C.text2, margin: 0 } } },
  ],
  slideNumber: { x: 12.55, y: 7.02, w: 0.4, h: 0.3, fontSize: 10, color: C.text2, align: "right" },
});

// ------------------------------------------------------------------------------------------ outils
async function icone(Composant, couleur, taille = 256) {
  const svg = ReactDOMServer.renderToStaticMarkup(React.createElement(Composant, { color: `#${couleur}`, size: String(taille) }));
  const png = await sharp(Buffer.from(svg)).resize(taille, taille).png().toBuffer();
  return "image/png;base64," + png.toString("base64");
}
const ombre = () => ({ type: "outer", color: "0B2530", opacity: 0.18, blur: 8, offset: 2, angle: 90 });

/** Capture d'écran posée sur une carte blanche ombrée (motif commun à toutes les captures). */
function capture(slide, fichier, x, y, w, ratio, nom) {
  const h = w / ratio, pad = 0.08;
  slide.addShape(pres.shapes.ROUNDED_RECTANGLE, {
    x: x - pad, y: y - pad, w: w + 2 * pad, h: h + 2 * pad, rectRadius: 0.08,
    fill: { color: C.background1 }, line: { color: C.background2, width: 0.75 }, shadow: ombre(), objectName: `carte-${nom}`,
  });
  slide.addImage({ path: path.join(CAPTURES, fichier), x, y, w, h, objectName: `capture-${nom}`, altText: nom });
  return { x, y, w, h };
}
function legende(slide, texte, x, y, w) {
  slide.addText(texte, { x, y, w, h: 0.32, fontSize: 11, italic: true, color: C.text2, margin: 0, isTextBox: true });
}

/**
 * Les cinq pastilles de protocole : mêmes noms d'objet (« !! ») sur toutes les diapositives,
 * pour que la transition Morph les déplace et les redimensionne d'une diapositive à l'autre.
 *   mode « rangee-bas »  : petite rangée en bas à droite ; `actif` = la pastille mise en avant
 *   mode « grande-rangee » : rangée centrée, toutes colorées (titre, conclusion)
 */
function pastilles(slide, mode, actif = null, tous = false) {
  if (mode === "grande-rangee") {
    const w = 1.75, h = 0.62, gap = 0.28, total = 5 * w + 4 * gap, x0 = (13.333 - total) / 2, y = 5.55;
    PROTOCOLES.forEach((p, i) => slide.addText(p.nom, {
      shape: pres.shapes.ROUNDED_RECTANGLE, rectRadius: 0.31, x: x0 + i * (w + gap), y, w, h,
      fill: { color: p.couleur }, color: C.background1, bold: true, fontSize: 18, align: "center", valign: "middle", margin: 0,
      objectName: `!!pastille-${p.cle}`,
    }));
    return;
  }
  let x = 7.2;
  PROTOCOLES.forEach((p) => {
    const enAvant = tous || p.cle === actif, grand = p.cle === actif;
    const w = grand ? 1.3 : 0.95, h = grand ? 0.46 : 0.36, y = grand ? 6.88 : 6.93;
    slide.addText(p.nom, {
      shape: pres.shapes.ROUNDED_RECTANGLE, rectRadius: h / 2, x, y, w, h,
      fill: { color: enAvant ? p.couleur : C.background2 }, color: enAvant ? C.background1 : C.text2,
      bold: enAvant, fontSize: grand ? 13 : 10, align: "center", valign: "middle", margin: 0,
      objectName: `!!pastille-${p.cle}`,
    });
    x += w + 0.08;
  });
}

/** Liste à puces du corps (14-16 pt), une puce par élément. */
function puces(slide, elements, x, y, w, h, taille = 16) {
  slide.addText(elements.map((t, i) => ({ text: t, options: { bullet: true, breakLine: i < elements.length - 1, paraSpaceAfter: 10 } })),
    { x, y, w, h, fontSize: taille, color: C.text1, valign: "top", margin: 0, isTextBox: true });
}

/** Encadré « Pourquoi ce protocole ? » : fond teinté, pastille de couleur du protocole. */
function pourquoi(slide, protocole, texte, x, y, w, h) {
  slide.addShape(pres.shapes.ROUNDED_RECTANGLE, { x, y, w, h, rectRadius: 0.12, fill: { color: C.background2 }, line: { color: C.background2 }, objectName: "encadre-pourquoi" });
  slide.addShape(pres.shapes.OVAL, { x: x + 0.25, y: y + 0.27, w: 0.22, h: 0.22, fill: { color: protocole.couleur }, line: { color: protocole.couleur } });
  slide.addText(`Pourquoi ${protocole.nom} ?`, { x: x + 0.6, y: y + 0.17, w: w - 0.8, h: 0.42, fontSize: 16, bold: true, color: C.text1, margin: 0, isTextBox: true });
  slide.addText(texte, { x: x + 0.25, y: y + 0.62, w: w - 0.5, h: h - 0.75, fontSize: 14, color: C.text1, valign: "top", margin: 0, isTextBox: true });
}

(async () => {
  const I = {
    surveiller: await icone(fa.FaHeartbeat, HEX.lt1), alerter: await icone(fa.FaBell, HEX.lt1), intervenir: await icone(fa.FaAmbulance, HEX.lt1),
    jwt: await icone(fa.FaLock, HEX.lt1), base: await icone(fa.FaDatabase, HEX.lt1), resilience: await icone(fa.FaShieldAlt, HEX.lt1),
    sante: await icone(fa.FaServer, HEX.lt1), navigateur: await icone(fa.FaDesktop, HEX.lt1), capteur: await icone(fa.FaMicrochip, HEX.lt1),
  };
  const pastilleIcone = (slide, img, couleur, x, y, d = 0.75) => {
    slide.addShape(pres.shapes.OVAL, { x, y, w: d, h: d, fill: { color: couleur }, line: { color: couleur } });
    slide.addImage({ data: img, x: x + d * 0.24, y: y + d * 0.24, w: d * 0.52, h: d * 0.52 });
  };

  // ======================================================================================== 1. Titre
  pres.addSection({ title: "Introduction" });
  let s = pres.addSlide({ masterName: "TITRE", sectionTitle: "Introduction" });
  s.addText("Smart Healthcare", { placeholder: "title" });
  s.addText("Plateforme orientée services d'hôpital connecté et de suivi de santé à domicile", { placeholder: "body" });
  s.addText("Projet Service Oriented Computing · 3ᵉ année cycle ingénieur", { x: 0.8, y: 4.45, w: 11.7, h: 0.4, fontSize: 16, color: C.accent1, margin: 0, isTextBox: true });
  pastilles(s, "grande-rangee");
  s.addNotes("Bonjour. Je vous présente Smart Healthcare, une plateforme qui relie un hôpital et des patients suivis à domicile. "
    + "L'enjeu du projet est de faire collaborer cinq services hétérogènes, chacun avec un protocole différent : gRPC, SOAP, REST, GraphQL et WebRTC. "
    + "Je vais vous montrer pourquoi chaque protocole a été choisi, comment l'orchestrateur les fait travailler ensemble, puis vous faire une démonstration en direct.");

  // ======================================================================================== 2. Le besoin
  s = pres.addSlide({ masterName: "CONTENU", sectionTitle: "Introduction" });
  s.addText("Le besoin : surveiller, alerter, intervenir", { placeholder: "title" });
  const cartes = [
    { titre: "Surveiller", texte: "Des capteurs envoient chaque seconde les constantes des patients suivis à domicile.", img: I.surveiller, c: C.accent1 },
    { titre: "Alerter", texte: "Le score NEWS2 classe chaque mesure : vert, orange (≥ 5) ou rouge (≥ 7).", img: I.alerter, c: C.accent3 },
    { titre: "Intervenir", texte: "Une alerte déclenche un workflow : ambulance, ou téléconsultation avec le médecin.", img: I.intervenir, c: C.accent2 },
  ];
  cartes.forEach((k, i) => {
    const x = 0.6 + i * 4.1;
    s.addShape(pres.shapes.ROUNDED_RECTANGLE, { x, y: 1.55, w: 3.8, h: 2.6, rectRadius: 0.12, fill: { color: C.background2 }, line: { color: C.background2 } });
    pastilleIcone(s, k.img, k.c, x + 0.3, 1.85);
    s.addText(k.titre, { x: x + 1.25, y: 1.9, w: 2.4, h: 0.6, fontSize: 22, bold: true, color: C.text1, valign: "middle", margin: 0, isTextBox: true });
    s.addText(k.texte, { x: x + 0.3, y: 2.85, w: 3.2, h: 1.15, fontSize: 15, color: C.text1, valign: "top", margin: 0, isTextBox: true });
  });
  [["5", "services hétérogènes"], ["5", "protocoles différents"], ["2", "workflows automatiques"], ["1", "commande pour tout lancer"]].forEach(([n, l], i) => {
    const x = 0.6 + i * 3.08;
    s.addText(n, { x, y: 4.45, w: 2.9, h: 1.15, fontSize: 66, bold: true, color: C.accent1, margin: 0, isTextBox: true });
    s.addText(l, { x, y: 5.6, w: 2.9, h: 0.45, fontSize: 15, color: C.text2, margin: 0, isTextBox: true });
  });
  pastilles(s, "rangee-bas");
  s.addNotes("Le besoin est simple à énoncer. Surveiller : des capteurs envoient les constantes chaque seconde. "
    + "Alerter : le score médical NEWS2 classe chaque mesure en vert, orange ou rouge. "
    + "Intervenir : une alerte déclenche automatiquement un processus, une ambulance pour une urgence, une téléconsultation pour une dégradation modérée. "
    + "Le tout repose sur cinq services, cinq protocoles, deux workflows, et démarre avec une seule commande.");

  // ======================================================================================== 3. Architecture
  s = pres.addSlide({ masterName: "CONTENU", sectionTitle: "Introduction" });
  s.addText("Architecture : une Gateway, cinq services, un orchestrateur", { placeholder: "title" });
  const ligne = (x1, y1, x2, y2) => s.addShape(pres.shapes.LINE, { x: Math.min(x1, x2), y: Math.min(y1, y2), w: Math.abs(x2 - x1) || 0.001, h: Math.abs(y2 - y1) || 0.001,
    flipV: y2 < y1, line: { color: C.text2, width: 1.25, endArrowType: "triangle" } });
  const boite = (texte, sous, x, y, w, h, fond, img) => {
    s.addShape(pres.shapes.ROUNDED_RECTANGLE, { x, y, w, h, rectRadius: 0.1, fill: { color: fond }, line: { color: fond }, shadow: ombre() });
    if (img) s.addImage({ data: img, x: x + 0.2, y: y + (h - 0.42) / 2, w: 0.42, h: 0.42 });
    s.addText([{ text: texte, options: { bold: true, fontSize: 16, breakLine: true } }, { text: sous, options: { fontSize: 12 } }],
      { x: x + (img ? 0.75 : 0.15), y, w: w - (img ? 0.85 : 0.3), h, color: C.background1, valign: "middle", margin: 0, isTextBox: true });
  };
  boite("Client web", "React · patient, médecin, admin", 0.6, 3.35, 2.6, 1.0, C.text2, I.navigateur);
  boite("API Gateway", "Nginx · contrôle JWT", 3.75, 3.35, 2.35, 1.0, C.text1);
  const services = [
    ["grpc", "S4 Télémétrie", "capteurs, NEWS2, alertes"], ["soap", "S1 Dossier & CNAM", "droits, feuilles de soins"],
    ["rest", "S2 Portail patient", "rendez-vous, profil"], ["graphql", "S3 Tableau de bord", "vue médicale consolidée"],
    ["webrtc", "S5 Téléconsultation", "vidéo, signalisation"],
  ];
  services.forEach(([cle, nom, role], i) => {
    const y = 1.45 + i * 0.97;
    ligne(6.1, 3.85, 6.75, y + 0.31);
    s.addText(P[cle].nom, { shape: pres.shapes.ROUNDED_RECTANGLE, rectRadius: 0.31, x: 6.8, y, w: 1.55, h: 0.62, fill: { color: P[cle].couleur },
      color: C.background1, bold: true, fontSize: 16, align: "center", valign: "middle", margin: 0, objectName: `!!pastille-${cle}` });
    s.addText([{ text: nom, options: { bold: true, fontSize: 15, breakLine: true } }, { text: role, options: { fontSize: 12, color: C.text2 } }],
      { x: 8.5, y: y - 0.06, w: 2.45, h: 0.74, color: C.text1, valign: "middle", margin: 0, isTextBox: true });
  });
  ligne(3.2, 3.85, 3.75, 3.85);
  s.addShape(pres.shapes.ROUNDED_RECTANGLE, { x: 11.05, y: 1.45, w: 1.7, h: 4.5, rectRadius: 0.1, fill: { color: C.background2 }, line: { color: C.accent1, width: 1.5, dashType: "dash" } });
  s.addText([{ text: "Orchestrateur", options: { bold: true, fontSize: 15, breakLine: true } },
    { text: "appelle les 5 services dans les workflows A et B", options: { fontSize: 12 } }],
  { x: 11.15, y: 1.6, w: 1.5, h: 4.2, color: C.text1, align: "center", valign: "middle", margin: 0, isTextBox: true });
  s.addText("Une base PostgreSQL par service · aucun accès à la base d'un autre service · contrats écrits d'abord (WSDL, OpenAPI, SDL, .proto, AsyncAPI)",
    { x: 0.6, y: 6.32, w: 12.1, h: 0.4, fontSize: 13, color: C.text2, margin: 0, isTextBox: true });
  s.addNotes("Voici l'architecture. Le navigateur ne parle qu'à une seule porte d'entrée, l'API Gateway Nginx, qui vérifie le jeton JWT avant de transmettre. "
    + "Derrière, cinq services indépendants, chacun avec sa propre base de données et son propre protocole. "
    + "L'orchestrateur, à droite, coordonne les processus métier en appelant chaque service dans son protocole. "
    + "Tous les contrats ont été écrits avant le code : WSDL, OpenAPI, SDL GraphQL, fichier proto et AsyncAPI. Voyons maintenant chaque service.");

  // ======================================================================================== 4 à 8. Les services
  pres.addSection({ title: "Les cinq services" });
  const service = ({ cle, titre, points, raison, fichier, ratio, leg, notes }) => {
    const sl = pres.addSlide({ masterName: "CONTENU", sectionTitle: "Les cinq services" });
    sl.addText(titre, { placeholder: "title" });
    puces(sl, points, 0.6, 1.55, 4.45, 3.1, 16);
    pourquoi(sl, P[cle], raison, 0.6, 4.75, 4.45, 1.6);
    const r = capture(sl, fichier, 5.55, 1.55, 7.1, ratio, cle);
    legende(sl, leg, 5.55, r.y + r.h + 0.15, 7.1);
    pastilles(sl, "rangee-bas", cle);
    sl.addNotes(notes);
    return sl;
  };

  service({
    cle: "grpc", titre: "S4 · Télémétrie en temps réel (gRPC)", fichier: "08-dossier-courbes.png", ratio: 2160 / 1215,
    points: ["Le capteur envoie ses mesures en flux continu (client-stream)",
      "Le serveur calcule le NEWS2 et détecte les urgences : crise cardiaque, détresse respiratoire, chute",
      "Constantes et alertes sont poussées en flux (server-stream) vers l'orchestrateur"],
    raison: "Flux continus sur HTTP/2, messages binaires compacts, contrat .proto partagé par Python, Node et C#.",
    leg: "Dossier patient pendant une crise : FC 165, courbes en direct (pont gRPC → navigateur)",
    notes: "Premier service, la télémétrie, en gRPC. Le capteur virtuel envoie ses mesures en flux continu ; le serveur calcule le score NEWS2 et détecte les urgences vitales. "
      + "Les alertes repartent elles aussi en flux vers l'orchestrateur. gRPC est fait pour cela : des flux sur HTTP/2, des messages binaires compacts, et un contrat proto compilé pour Python, pour Node et pour C#. "
      + "Le navigateur ne parle pas gRPC : l'orchestrateur traduit le flux en Server-Sent Events, ce qui alimente ces courbes en direct.",
  });
  // SOAP : capture haute (carte de workflow), disposition propre
  {
    const sl = pres.addSlide({ masterName: "CONTENU", sectionTitle: "Les cinq services" });
    sl.addText("S1 · Dossier patient et CNAM (SOAP)", { placeholder: "title" });
    puces(sl, ["4 opérations : verifierDroitsCNAM, emettreFeuilleDeSoins, consulterHistorique, comparerGaranties",
      "Remboursement CNAM : 80 %, 50 %, 100 % en affection longue durée, plafond annuel, lettres-clés (C, CS, K…)",
      "Erreurs typées en SOAP Fault : DROITS_FERMES, ACTE_NON_COUVERT…"], 0.6, 1.55, 5.9, 3.0, 16);
    pourquoi(sl, P.soap, "Système institutionnel : contrat strict WSDL + XSD écrit d'abord, données certifiées, erreurs normalisées.", 0.6, 4.6, 5.9, 1.45);
    legende(sl, "À droite : l'échange SOAP réel du workflow d'urgence (taux 100 %, ALD)", 0.6, 6.2, 5.9);
    capture(sl, "09-workflow-a.png", 7.3, 1.5, 5.35, 1320 / 1142, "soap");
    pastilles(sl, "rangee-bas", "soap");
    sl.addNotes("Deuxième service, le dossier patient et l'assurance CNAM, en SOAP. Il simule un système institutionnel : le contrat WSDL et XSD a été écrit en premier, et le code Java en est généré. "
      + "Il calcule les remboursements, 80, 50 ou 100 % en affection longue durée, avec plafond annuel, et signale les erreurs par des SOAP Faults typées, comme droits fermés. "
      + "À droite, on voit l'échange réel du workflow d'urgence : l'orchestrateur, écrit en Python, a appelé ce service Java grâce au seul WSDL.");
  }
  // REST : capture principale + Swagger en médaillon
  {
    const sl = pres.addSlide({ masterName: "CONTENU", sectionTitle: "Les cinq services" });
    sl.addText("S2 · Portail patient et rendez-vous (REST)", { placeholder: "title" });
    puces(sl, ["Créneaux, rendez-vous (réserver, modifier, annuler), profil, ordonnances, ambulance",
      "Pagination, validation, codes HTTP : 201, 400, 403, 404, 409 si le créneau est déjà pris",
      "Erreurs au standard RFC 9457, documentation OpenAPI (Swagger)"], 0.6, 1.55, 4.45, 3.1, 16);
    pourquoi(sl, P.rest, "Des ressources simples à créer, lire, modifier, supprimer : la sémantique HTTP suffit.", 0.6, 4.75, 4.45, 1.6);
    capture(sl, "02-patient-rendez-vous.png", 6.05, 1.55, 6.6, 2160 / 1215, "rest");
    capture(sl, "04-swagger-rest.png", 5.45, 3.95, 3.9, 2160 / 1215, "rest-swagger");
    legende(sl, "Espace patient : réservation · Swagger : essai avec jeton → 200", 9.55, 5.45, 3.1);
    pastilles(sl, "rangee-bas", "rest");
    sl.addNotes("Troisième service, le portail patient, en REST. Ce sont des ressources simples : créneaux, rendez-vous, profil, ordonnances. "
      + "REST utilise les verbes et les codes HTTP : 201 à la création, 409 si le créneau vient d'être pris, 403 si un patient tente de lire le dossier d'un autre. "
      + "La documentation OpenAPI est générée, et on peut tout essayer dans Swagger, comme en médaillon.");
  }
  // GraphQL : capture principale + Sandbox en médaillon
  {
    const sl = pres.addSlide({ masterName: "CONTENU", sectionTitle: "Les cinq services" });
    sl.addText("S3 · Tableau de bord médical (GraphQL)", { placeholder: "title" });
    puces(sl, ["La fiche patient complète en une seule requête, qui assemble 4 sources",
      "DataLoader : un seul appel par source, même pour toute la liste (pas de problème N+1)",
      "Subscription nouvelleAlerte : les alertes arrivent en direct (WebSocket)"], 0.6, 1.55, 4.45, 3.1, 16);
    pourquoi(sl, P.graphql, "Le médecin choisit exactement les données utiles, sans sur- ni sous-récupération.", 0.6, 4.75, 4.45, 1.6);
    capture(sl, "07-medecin-alerte.png", 6.05, 1.55, 6.6, 2160 / 1215, "graphql");
    capture(sl, "05-sandbox-graphql.png", 5.45, 3.9, 3.95, 1360 / 820, "graphql-sandbox");
    legende(sl, "Alerte reçue en direct · requête FichePatient dans Apollo Sandbox", 9.55, 5.45, 3.1);
    pastilles(sl, "rangee-bas", "graphql");
    sl.addNotes("Quatrième service, le tableau de bord médical, en GraphQL. Le médecin demande exactement ce dont il a besoin : la fiche complète du patient arrive en une seule requête, qui assemble la base locale, la télémétrie et deux services REST. "
      + "Le DataLoader regroupe les appels pour éviter le problème N+1. Et grâce à la subscription, la crise cardiaque que vous voyez à droite est arrivée en direct, sans recharger la page.");
  }
  // Téléconsultation : capture à gauche, texte à droite (variation)
  {
    const sl = pres.addSlide({ masterName: "CONTENU", sectionTitle: "Les cinq services" });
    sl.addText("S5 · Téléconsultation vidéo (WebRTC + SignalR, en C#)", { placeholder: "title" });
    const r = capture(sl, "10-teleconsultation-medecin.png", 0.6, 1.55, 7.2, 2160 / 1215, "webrtc");
    legende(sl, "Salle du médecin : vidéo pair à pair, constantes en direct, brouillon par IA locale (caméra simulée)", 0.6, r.y + r.h + 0.15, 7.2);
    puces(sl, ["SignalR (C# / .NET 10) : signalisation (offre, réponse, ICE) et notifications au médecin et au patient",
      "WebRTC : la vidéo passe directement d'un navigateur à l'autre",
      "Pendant l'appel : constantes en direct et brouillon de compte rendu par une IA locale"], 8.3, 1.55, 4.4, 3.1, 16);
    pourquoi(sl, P.webrtc, "Média temps réel à faible latence, sans passer par le serveur. L'IA rédige, le médecin décide.", 8.3, 4.75, 4.4, 1.6);
    pastilles(sl, "rangee-bas", "webrtc");
    sl.addNotes("Cinquième service, en bonus : la téléconsultation, écrite en C# avec ASP.NET Core : c'est le quatrième langage de la plateforme, avec Java, Python et Node, ce qui montre que seuls les contrats comptent. SignalR sert à la signalisation et aux notifications ; la vidéo elle-même passe directement d'un navigateur à l'autre en WebRTC, sans transiter par le serveur. "
      + "Pendant l'appel, le médecin voit les constantes du patient en direct. Une IA locale, qui tourne sur la plateforme sans aucune donnée envoyée à l'extérieur, propose un brouillon de compte rendu ; c'est toujours le médecin qui décide.");
  }

  // ======================================================================================== 9. Orchestration
  pres.addSection({ title: "Orchestration et qualité" });
  s = pres.addSlide({ masterName: "CONTENU", sectionTitle: "Orchestration et qualité" });
  s.addText("Orchestration : deux workflows automatiques", { placeholder: "title" });
  const chaine = (titre, sous, etapes, y) => {
    s.addText([{ text: titre, options: { bold: true, fontSize: 18, breakLine: true } }, { text: sous, options: { fontSize: 13, color: C.text2 } }],
      { x: 0.6, y, w: 12.1, h: 0.7, color: C.text1, margin: 0, isTextBox: true });
    const n = etapes.length, gap = 0.1, w = (12.1 - (n - 1) * gap) / n;
    etapes.forEach(([cle, libelle], i) => {
      const x = 0.6 + i * (w + gap);
      s.addShape(pres.shapes.ROUNDED_RECTANGLE, { x, y: y + 0.8, w, h: 1.05, rectRadius: 0.08, fill: { color: C.background2 }, line: { color: P[cle].couleur, width: 1.5 } });
      s.addText(P[cle].nom, { x, y: y + 0.86, w, h: 0.3, fontSize: 11, bold: true, color: P[cle].couleur, align: "center", margin: 0, isTextBox: true });
      s.addText(libelle, { x: x + 0.04, y: y + 1.14, w: w - 0.08, h: 0.66, fontSize: 12, color: C.text1, align: "center", valign: "top", margin: 0, isTextBox: true });
    });
  };
  chaine("Workflow A : urgence vitale", "alerte ROUGE (crise cardiaque, chute…) · tout s'enchaîne en moins d'une seconde", [
    ["grpc", "Alerte reçue"], ["soap", "Historique certifié"], ["soap", "Droits CNAM"], ["rest", "Ambulance P1"],
    ["rest", "RDV d'urgence"], ["graphql", "Fiche d'intervention"], ["soap", "Feuille de soins"]], 1.45);
  chaine("Workflow B : pré-alerte et téléconsultation", "alerte ORANGE · le médecin traitant est notifié et décide", [
    ["grpc", "Alerte reçue"], ["graphql", "Pré-alerte"], ["rest", "Choix du médecin"], ["soap", "Couverture CNAM"], ["rest", "RDV"],
    ["webrtc", "Appel vidéo"], ["webrtc", "Fin d'appel"], ["rest", "Suite selon décision"], ["soap", "Feuille de soins"], ["graphql", "Compte rendu"]], 3.65);
  s.addText("Chaque étape est enregistrée avant d'être exécutée, rejouée en cas d'erreur passagère, compensée si besoin, et suivie en direct par l'administrateur. La décision « ambulance » bascule vers le workflow A.",
    { x: 0.6, y: 5.85, w: 12.1, h: 0.75, fontSize: 14, color: C.text1, margin: 0, isTextBox: true });
  pastilles(s, "rangee-bas", null, true);
  s.addNotes("L'orchestrateur met tout cela en musique avec deux workflows. Le workflow A, pour une alerte rouge : historique et droits en SOAP, ambulance et rendez-vous d'urgence en REST, fiche d'intervention en GraphQL, feuille de soins en SOAP. Le tout en moins d'une seconde. "
    + "Le workflow B, pour une alerte orange : il choisit le médecin traitant, vérifie la prise en charge, crée la téléconsultation et attend la fin de l'appel. Selon la décision du médecin, il réserve une consultation ou bascule vers le workflow d'urgence. "
    + "Chaque étape est enregistrée, rejouée en cas d'erreur passagère, et compensée si nécessaire.");

  // ======================================================================================== 10. Sécurité et résilience
  s = pres.addSlide({ masterName: "CONTENU", sectionTitle: "Orchestration et qualité" });
  s.addText("Sécurité et résilience", { placeholder: "title" });
  [
    [I.jwt, C.accent4, "JWT, trois rôles", "Vérifié par la Gateway puis par chaque service : un patient ne voit que ses données."],
    [I.base, C.accent5, "Une base par service", "Sept bases PostgreSQL, sans aucun accès croisé entre services."],
    [I.resilience, C.accent1, "Résilience", "Disjoncteur, nouvelles tentatives, idempotence ; une seule ambulance par crise."],
    [I.sante, C.accent3, "Supervision", "Santé de chaque service en direct, corrélation de bout en bout."],
  ].forEach(([img, c, titre, texte], i) => {
    const x = 0.6 + (i % 2) * 3.3, y = 1.6 + Math.floor(i / 2) * 2.35;
    pastilleIcone(s, img, c, x, y, 0.7);
    s.addText(titre, { x, y: y + 0.85, w: 3.0, h: 0.45, fontSize: 17, bold: true, color: C.text1, margin: 0, isTextBox: true });
    s.addText(texte, { x, y: y + 1.3, w: 3.0, h: 0.95, fontSize: 14, color: C.text1, valign: "top", margin: 0, isTextBox: true });
  });
  {
    const r = capture(s, "03-admin-sante.png", 7.4, 1.65, 5.25, 2160 / 1215, "sante");
    legende(s, "Espace administrateur : santé de tous les services", 7.4, r.y + r.h + 0.15, 5.25);
  }
  pastilles(s, "rangee-bas");
  s.addNotes("Côté sécurité, l'authentification repose sur des jetons JWT avec trois rôles. La Gateway les vérifie, puis chaque service les revérifie : un appel qui contournerait la Gateway est refusé, et un patient ne voit que ses propres données. "
    + "Chaque service a sa propre base, sans accès croisé. Pour la résilience : disjoncteur quand une source tombe, nouvelles tentatives, idempotence, et une seule ambulance par épisode de crise. "
    + "L'administrateur suit la santé de tous les services en direct.");

  // ======================================================================================== 11. Qualité
  s = pres.addSlide({ masterName: "CONTENU", sectionTitle: "Orchestration et qualité" });
  s.addText("Qualité : tout est testé, tout démarre en une commande", { placeholder: "title" });
  [["370", "tests unitaires et d'intégration", C.accent1], ["87", "vérifications d'API (Postman)", C.accent4], ["29", "vérifications dans un vrai navigateur, dont un appel vidéo", C.accent6],
    ["4", "scénarios de workflows avec les vrais services", C.accent3], ["7", "contrats validés automatiquement", C.accent5]].forEach(([n, l, c], i) => {
    const col = i % 3, rang = Math.floor(i / 3), x = 0.6 + col * 4.1, y = 1.55 + rang * 2.15;
    s.addText(n, { x, y, w: 3.8, h: 1.05, fontSize: 60, bold: true, color: c, margin: 0, isTextBox: true });
    s.addText(l, { x, y: y + 1.05, w: 3.7, h: 0.75, fontSize: 15, color: C.text1, valign: "top", margin: 0, isTextBox: true });
  });
  s.addShape(pres.shapes.ROUNDED_RECTANGLE, { x: 8.3, y: 3.75, w: 4.4, h: 1.9, rectRadius: 0.12, fill: { color: C.text1 }, line: { color: C.text1 } });
  s.addText([{ text: "docker compose up --build", options: { fontFace: "Courier New", bold: true, fontSize: 16, color: C.background1, breakLine: true } },
    { text: "toute la plateforme : 7 bases, 12 conteneurs, données de démo, IA locale", options: { fontSize: 13, color: C.background2 } }],
  { x: 8.55, y: 3.9, w: 4.0, h: 1.6, valign: "middle", margin: 0, isTextBox: true });
  s.addText("Tous les tests se lancent avec Docker seul : ./scripts/tester-tout.sh", { x: 0.6, y: 6.15, w: 12.1, h: 0.4, fontSize: 14, color: C.text2, margin: 0, isTextBox: true });
  pastilles(s, "rangee-bas");
  s.addNotes("Tout cela est testé : 370 tests unitaires et d'intégration, 87 vérifications d'API à travers la Gateway, 29 vérifications dans un vrai navigateur, dont un appel vidéo réel, et quatre scénarios de workflows avec les vrais services. "
    + "Les sept contrats sont validés automatiquement. Et toute la plateforme, bases, données de démonstration et IA comprises, démarre avec une seule commande.");

  // ======================================================================================== 12. Démonstration
  pres.addSection({ title: "Démonstration" });
  s = pres.addSlide({ masterName: "CONTENU", sectionTitle: "Démonstration" });
  s.addText("Démonstration en direct", { placeholder: "title" });
  [["1", "Crise cardiaque injectée dans le capteur", "Alerte en direct, ambulance, workflow A en 7 étapes", C.accent2],
    ["2", "Désaturation progressive", "Notification, appel vidéo, décision du médecin (workflow B)", C.accent3],
    ["3", "Chaque service à l'écran", "Swagger, Apollo Sandbox, échange SOAP, flux gRPC", C.accent1]].forEach(([n, titre, texte, c], i) => {
    const y = 1.6 + i * 1.5;
    s.addText(n, { shape: pres.shapes.OVAL, x: 0.6, y, w: 0.75, h: 0.75, fill: { color: c }, color: C.background1, bold: true, fontSize: 22, align: "center", valign: "middle", margin: 0 });
    s.addText([{ text: titre, options: { bold: true, fontSize: 18, breakLine: true } }, { text: texte, options: { fontSize: 15, color: C.text2 } }],
      { x: 1.6, y: y - 0.05, w: 5.55, h: 1.0, color: C.text1, valign: "top", margin: 0, isTextBox: true });
  });
  capture(s, "06-workflow-b.png", 7.4, 1.5, 5.25, 1320 / 996, "demo");
  pastilles(s, "rangee-bas", null, true);
  s.addNotes("Passons à la démonstration. Je vais injecter une crise cardiaque dans le capteur : vous verrez l'alerte arriver en direct et le workflow A s'exécuter. "
    + "Puis une désaturation : le médecin et le patient seront notifiés, et nous ferons la téléconsultation. Enfin, je vous montrerai chaque service individuellement.");

  // ======================================================================================== 13. Conclusion
  s = pres.addSlide({ masterName: "TITRE", sectionTitle: "Démonstration" });
  s.addText("Merci", { placeholder: "title" });
  s.addText("Cinq protocoles, chacun choisi pour son usage, coordonnés par une orchestration traçable, sécurisée et résiliente.", { placeholder: "body" });
  s.addText("Questions ?", { x: 0.8, y: 4.45, w: 11.7, h: 0.5, fontSize: 22, bold: true, color: C.accent1, margin: 0, isTextBox: true });
  pastilles(s, "grande-rangee");
  s.addNotes("Pour conclure : cinq protocoles, chacun choisi pour ce qu'il fait le mieux, coordonnés par une orchestration traçable de bout en bout, sécurisée par JWT et résiliente aux pannes. Merci de votre attention, je suis prêt pour vos questions.");

  await pres.writeFile({ fileName: SORTIE });
  const { applyTheme } = require(process.env.APPLY_THEME);
  await applyTheme(SORTIE, THEME);
  console.log("écrit :", SORTIE);
})().catch((e) => { console.error(e); process.exit(1); });
