# Modifier un contrôleur

Un contrôleur sert les routes d'un module. C'est un fichier comme un autre.

## Changer l'adresse de la route d'un workflow

Ouvrez le workflow, puis **Réglages** : sous **Route**, changez **Méthode** et **Chemin**. L'outil écrit ensemble le workflow et le contrôleur.

## Ajouter une route

Ouvrez le contrôleur : **Nouvelle route…**, sous la liste des routes, en crée une simple sans code. Voir [Routes](../routes.md).

## En écrire une vous-même

Ouvrez le fichier `*.controller.ts` dans l'explorateur et écrivez-la, comme dans tout projet NestJS.

```ts
// Ajoutez Get à l'import de "@nestjs/common".
@Get("ping")
ping() {
  return { ok: true };
}
```

Une route sans décorateur d'accès est publique. Voir [les décorateurs](../reference/routes.md).
