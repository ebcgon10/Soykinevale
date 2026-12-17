# SOYKINEVALE: agenda de sesiones

Los clientes reservan y anulan sus horas. El administrador maneja la agenda y publica clases guiadas.
Node + Express + PostgreSQL. No requiere compilar nada.

## Publicar en Railway

1. Sube esta carpeta a un repositorio **privado** de GitHub (sin `node_modules`).
2. En Railway crea un proyecto nuevo y elige desplegar desde ese repositorio. El primer despliegue fallará: aún falta la base.
3. En el mismo proyecto agrega una base de datos **PostgreSQL**.
4. En el servicio de la app, pestaña **Variables**, agrega:

   | Variable | Valor |
   |---|---|
   | `DATABASE_URL` | `${{Postgres.DATABASE_URL}}` (usa el nombre de tu servicio si no se llama Postgres) |
   | `ADMIN_EMAIL` | tu correo |
   | `ADMIN_PASSWORD` | una contraseña de 8 caracteres o más |
   | `NODE_ENV` | `production` |

5. Aplica los cambios para volver a desplegar. Las tablas, tu cuenta y los 300 ejercicios se crean solos.
6. En **Settings > Networking** genera un dominio público. Ese es el enlace para tus clientes.
7. Entra con tu correo y revisa horarios y cupos en **Ajustes**.

Cuando confirmes que puedes entrar, borra la variable `ADMIN_PASSWORD`. Si olvidas la contraseña, agrégala otra vez con un valor nuevo y vuelve a desplegar: la app la aplica al arrancar.
Activa las copias de seguridad de la base si tu plan de Railway las incluye.

## Reglas

- Lunes a viernes de 08:00 a 12:30, hora de Chile. Las sesiones parten cada 30 minutos, de 08:00 a 11:30.
- Máximo 3 personas al mismo tiempo, contando las sesiones que se cruzan: con 3 reservas a las 08:00, las 08:30 quedan ocupadas.
- Cada sesión dura 1 hora y debe terminar antes del cierre.
- El cliente anula hasta 60 minutos antes. El administrador puede anular hasta que comience.
- Una sesión por cliente al día.
- Horarios, cupos, frecuencia de inicio, anticipación y plazo se cambian en **Ajustes**. Las reservas ya hechas se mantienen.

## Clase guiada

En la Agenda, cambia una hora o un día completo a **Clase guiada**. El cliente puede reservar igual y ve que no estará su kine.
Con **Preparar clase** eliges los ejercicios y defines series, repeticiones, peso y pausa. También puedes crear clases sin fecha desde **Clases**.

## Probar en tu computador

Necesitas Node 20 o superior y PostgreSQL:

```
npm install
DATABASE_URL=postgres://usuario:clave@localhost:5432/agenda ADMIN_EMAIL=tu@correo.cl ADMIN_PASSWORD=una-clave-larga npm start
```

Pruebas (borra el contenido de la base indicada): `TEST_DATABASE_URL=postgres://... npm test`
