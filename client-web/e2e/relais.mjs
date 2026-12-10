// Relais TCP utilisé quand les tests de bout en bout tournent dans un conteneur (scripts/tester-tout.sh --e2e).
//
// La caméra (getUserMedia) n'est disponible qu'en contexte sécurisé : HTTPS ou http://localhost.
// Depuis un conteneur, la plateforme est sur http://host.docker.internal:<port>, qui n'est PAS sécurisé.
// Ce relais expose ces ports sur localhost dans le conteneur : le navigateur de test visite
// http://localhost:<port>, comme un utilisateur réel. Fonctionne aussi pour WebSocket et SSE (simple TCP).
//
//   node e2e/relais.mjs 8080 8090        # localhost:8080 → host.docker.internal:8080, idem 8090
import net from 'node:net';

const HOTE = process.env.HOTE_CIBLE ?? 'host.docker.internal';
for (const port of process.argv.slice(2).map(Number)) {
  net.createServer((client) => {
    const cible = net.connect(port, HOTE);
    client.pipe(cible).pipe(client);
    const fermer = () => { client.destroy(); cible.destroy(); };
    client.on('error', fermer);
    cible.on('error', fermer);
  }).listen(port, '127.0.0.1', () => console.log(`relais localhost:${port} → ${HOTE}:${port}`));
}
