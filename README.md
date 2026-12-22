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
- El monitor lee `confogl_match_name` y reconoce automáticamente nombres como ZoneMod, NextMod, VanillaT2, VanillaMax, SuperVanilla, ProMod y Confogl.
- Para modos propios que no publiquen un nombre en esa ConVar —por ejemplo Gauntlet, Tank Run o MultiCOOP 8— define `nicesv_cf_mode` en el archivo de configuración que carga ese modo:
  - `nicesv_cf_mode "Gauntlet"`
  - `nicesv_cf_mode "Tank Run"`
  - `nicesv_cf_mode "MultiCOOP 8"`
- El plugin SourceMod 1.4.0 envía esa etiqueta junto al estado del servidor. Compila `sourcemod/scripting/nicesv_cloudflare.sp` con SourceMod 1.12 y SteamWorks, reemplaza el `.smx` del servidor y recarga el plugin.
- Si `nicesv_cf_mode` queda vacío, el monitor utiliza el nombre de configuración disponible y, como último recurso, el modo general de juego (Versus/Coop).
- La página consulta el modo activo junto con el estado general cada 2 minutos para mantener bajo el consumo de solicitudes.
