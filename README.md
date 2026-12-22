# NICE SHOT | L4D2 Monitor

Monitor público de Left 4 Dead 2 con Flask y consultas UDP A2S_INFO / A2S_PLAYER.

## Publicar
1. Subir los archivos del proyecto a la raíz del repositorio.
2. En Render: New > Blueprint, seleccionar este repositorio y desplegar con `render.yaml`.
3. Visitar la URL pública que proporcione Render.

## Probar localmente
`pip install -r requirements.txt` y `python app.py`, luego `http://localhost:5000`.

## Importante
- Dirección: 38.7.197.74:25579, suponiendo que es el puerto A2S.
- Render necesita salida UDP hacia el servidor; el firewall debe permitir consultas y respuestas.
- El modo competitivo exacto no puede inferirse de forma fiable solo con A2S_INFO.
- La imagen de portada es ilustrativa; el nombre del mapa se obtiene en vivo.
- Un plan gratuito puede suspenderse tras inactividad.

## Detección del modo activo
- El plugin consulta automáticamente el nombre de la configuración activa mediante los natives opcionales `LGO_IsMatchModeLoaded` y `LGO_GetConfigName` del framework Confogl/Competitive Rework. Esto identifica ZoneMod, NextMod, VanillaT2, VanillaMax, SuperVanilla y cualquier otra configuración registrada, sin editar sus archivos.
- Si esos natives no están disponibles, utiliza `confogl_match_name` como compatibilidad. Para modos independientes, reconoce nombres de plugins dedicados como Gauntlet o Tank Run; MultiCOOP 8 también puede identificarse por `survivor_limit` en modo cooperativo.
- `nicesv_cf_mode` se conserva únicamente para compatibilidad con archivos antiguos y su valor se ignora. No hay que configurarlo.
- Compila `sourcemod/scripting/nicesv_cloudflare.sp` con SourceMod 1.12 y SteamWorks, instala el `.smx` y recarga el plugin.
- Los nombres de configuraciones personalizadas no incluidos en la lista conocida también se muestran usando el nombre real de su carpeta/configuración.
- La página consulta el modo activo junto con el estado general cada 2 minutos para mantener bajo el consumo de solicitudes.
