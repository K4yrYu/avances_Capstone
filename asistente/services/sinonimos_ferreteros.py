"""
Sinónimos ferreteros chilenos y expansión semántica de consultas.

Mapea términos coloquiales, técnicos y alternativos a las palabras
que realmente aparecen en los nombres y descripciones del catálogo SFI.
La búsqueda de productos usa este módulo para ampliar la consulta del
usuario antes de buscar, mejorando el recall sin sacrificar precisión.
"""

import re
import unicodedata
from difflib import SequenceMatcher


def _normalizar(texto):
    texto = unicodedata.normalize('NFKD', str(texto).lower())
    return ''.join(c for c in texto if not unicodedata.combining(c))


PALABRAS_CONVERSACIONALES = {
    'necesito', 'necesita', 'necesitas', 'quiero', 'quiere', 'busco',
    'buscar', 'muestra', 'mostrar', 'recomienda', 'recomendar', 'ayuda',
    'ayudar', 'guia', 'orienta', 'orientar', 'arreglar', 'reparar',
    'instalar', 'cambiar', 'calcular', 'producto', 'productos', 'material',
    'materiales', 'herramienta', 'herramientas', 'proyecto', 'proyectos',
    'maestro', 'maestros', 'profesional', 'profesionales', 'pintar',
    'pintura', 'sirve', 'servir', 'economico', 'economica', 'precio',
    'cantidad', 'alternativa', 'alternativas',
    # Vocabulario de intención y de proyectos usado antes de consultar el
    # catálogo. Mantenerlo acotado evita corregir nombres comerciales.
    'estandar', 'presupuesto', 'cotizar', 'comparar', 'explicar',
    'construir', 'fabricar', 'armar', 'pegar', 'sellar', 'impermeabilizar',
    'techo', 'techumbre', 'policarbonato', 'ceramica', 'porcelanato',
    'piso', 'flotante', 'laminado', 'radier', 'quincho', 'mueble',
    'mesa', 'silla', 'closet', 'repisas', 'madera', 'metal', 'hormigon', 'habitacion',
    'superficie', 'pared', 'muro', 'color', 'adhesivo', 'pegamento',
    'caneria', 'tuberia', 'manguera', 'lavadora', 'lavaplatos',
    'desague', 'gasfiteria', 'electricidad', 'construccion',
}

# Errores fonéticos frecuentes en español que una distancia de edición
# conservadora no puede resolver sin volverse demasiado permisiva.
CORRECCIONES_FRECUENTES = {
    'siya': 'silla',
    'seramica': 'ceramica',
    'gasfiter': 'gasfiteria',
}


def _distancia_damerau(valor, candidato):
    """Distancia de edición con transposición de dos letras contiguas.

    Se usa únicamente sobre los mejores candidatos ya filtrados. Así se
    reconocen errores como ``ashedivo`` o ``lavdora`` sin comparar cada
    palabra contra todo el catálogo mediante una operación costosa.
    """
    anterior = list(range(len(candidato) + 1))
    anteanterior = None
    for indice_valor, letra_valor in enumerate(valor, start=1):
        actual = [indice_valor]
        for indice_candidato, letra_candidato in enumerate(candidato, start=1):
            actual.append(min(
                actual[-1] + 1,
                anterior[indice_candidato] + 1,
                anterior[indice_candidato - 1] + (letra_valor != letra_candidato),
            ))
            if (
                anteanterior is not None
                and indice_valor > 1
                and indice_candidato > 1
                and letra_valor == candidato[indice_candidato - 2]
                and valor[indice_valor - 2] == letra_candidato
            ):
                actual[-1] = min(actual[-1], anteanterior[indice_candidato - 2] + 1)
        anteanterior, anterior = anterior, actual
    return anterior[-1]


def _correccion_inequivoca(normalizada, similitudes):
    """Devuelve una corrección solo si hay un candidato claramente mejor."""
    if not similitudes:
        return ''
    mejor_ratio, mejor = similitudes[0]
    segundo_ratio = similitudes[1][0] if len(similitudes) > 1 else 0
    if mejor_ratio >= 0.87 or (
        mejor_ratio >= 0.84 and mejor_ratio - segundo_ratio >= 0.06
    ):
        return mejor

    # Una edición en palabras medianas o dos en palabras largas son errores
    # cotidianos razonables. También exigimos separación respecto del segundo
    # candidato para no convertir una palabra válida en otra por accidente.
    distancia_maxima = 1 if len(normalizada) < 7 else 2
    distancia = _distancia_damerau(normalizada, mejor)
    segundo_candidato = similitudes[1][1] if len(similitudes) > 1 else ''
    segunda_distancia = (
        _distancia_damerau(normalizada, segundo_candidato)
        if segundo_candidato else distancia_maxima + 2
    )
    if distancia <= distancia_maxima and segunda_distancia > distancia:
        return mejor
    return ''


def corregir_vocabulario_conversacional(texto):
    """Corrige acciones comunes solo cuando la coincidencia es inequívoca.

    No utiliza nombres comerciales ni códigos, por lo que tolera errores como
    ``necsito`` o ``qiero`` sin modificar marcas, SKU ni medidas.
    """
    candidatos = sorted(PALABRAS_CONVERSACIONALES)

    def corregir(coincidencia):
        palabra = coincidencia.group(0)
        normalizada = _normalizar(palabra)
        if normalizada in CORRECCIONES_FRECUENTES:
            return CORRECCIONES_FRECUENTES[normalizada]
        if len(normalizada) < 5 or normalizada in PALABRAS_CONVERSACIONALES:
            return palabra
        similitudes = sorted(
            (
                (SequenceMatcher(None, normalizada, candidato).ratio(), candidato)
                for candidato in candidatos
                if candidato[0] == normalizada[0]
            ),
            reverse=True,
        )
        mejor = _correccion_inequivoca(normalizada, similitudes)
        if mejor:
            return mejor
        return palabra

    return re.sub(r'\b[a-záéíóúñü]+\b', corregir, str(texto or ''), flags=re.IGNORECASE)


def corregir_terminos(palabras, vocabulario=()):
    """Corrige solo errores tipográficos con una coincidencia inequívoca.

    ``vocabulario`` se entrega desde el catálogo activo para que la corrección
    nunca sugiera una marca o producto inexistente. Las frases de más de una
    palabra no se usan como candidatos porque son ambiguas por sí solas.
    """
    candidatos = {
        _normalizar(termino)
        for termino in (*SINONIMOS.keys(), *vocabulario)
        if ' ' not in _normalizar(termino) and len(_normalizar(termino)) >= 4
    }
    palabras_protegidas = {
        palabra
        for frase in SINONIMOS
        for palabra in _normalizar(frase).split()
    }
    resultado = []
    for palabra in palabras:
        normalizada = _normalizar(palabra)
        if (
            len(normalizada) < 4
            or normalizada in candidatos
            or normalizada in palabras_protegidas
        ):
            resultado.append(palabra)
            continue
        coincidencias = sorted(
            (
                (SequenceMatcher(None, normalizada, candidato).ratio(), candidato)
                for candidato in candidatos
            ),
            reverse=True,
        )
        # Para el vocabulario amplio del catálogo mantenemos un umbral más
        # estricto que para las intenciones conversacionales.
        mejor_ratio, mejor = coincidencias[0] if coincidencias else (0, '')
        segundo_ratio = coincidencias[1][0] if len(coincidencias) > 1 else 0
        correccion = _correccion_inequivoca(normalizada, coincidencias[:5])
        if (
            mejor_ratio >= 0.84 and mejor_ratio - segundo_ratio >= 0.08
        ) or (
            correccion == mejor
            and _distancia_damerau(normalizada, mejor) == 1
        ):
            resultado.append(mejor)
        else:
            resultado.append(palabra)
    return resultado


# ---------------------------------------------------------------------------
# 1. SINÓNIMOS DIRECTOS
#
# Clave: término que podría escribir el usuario (normalizado, sin tildes).
# Valor: tupla de palabras del catálogo que deben inyectarse en la búsqueda.
#
# Regla: las palabras de expansión deben existir literalmente en al menos un
# nombre, descripción o uso_recomendado de un producto activo.
# ---------------------------------------------------------------------------

SINONIMOS: dict[str, tuple[str, ...]] = {
    # ── Herramientas de medición ──
    'flexometro':       ('cinta', 'metrica'),
    'wincha':           ('cinta', 'metrica'),
    'huincha':          ('cinta', 'metrica'),
    'metro':            ('cinta', 'metrica'),
    'medir':            ('cinta', 'metrica'),

    # ── Taladro y perforación ──
    'atornillador':     ('taladro',),
    'destornillador':   ('taladro',),
    'atornillar':       ('taladro',),
    'perforadora':      ('taladro', 'percutor'),
    'perforar':         ('taladro', 'percutor'),
    'broca':            ('taladro',),
    'rotomartillo':     ('taladro', 'percutor'),
    'drill':            ('taladro',),

    # ── Martillo ──
    'combo':            ('martillo',),
    'mazo':             ('martillo',),
    'maceta':           ('martillo',),
    'clavar':           ('martillo', 'clavo'),

    # ── Sierra / corte ──
    'serrucho':         ('sierra',),
    'cortar':           ('sierra',),
    'trozar':           ('sierra',),
    'disco':            ('sierra', 'circular'),
    # Corte de tuberías plásticas. El catálogo puede describir la herramienta
    # como "cortatubo plástico" aunque el cliente diga "corta tubos PVC".
    'cortatubo':        ('cortatubo', 'plastico'),
    'corta tubo':       ('cortatubo', 'plastico'),
    'corta tubos':      ('cortatubo', 'plastico'),
    'cortar tubo':      ('cortatubo', 'plastico'),
    'cortar tubos':     ('cortatubo', 'plastico'),

    # â”€â”€ JardinerÃ­a / movimiento de tierra â”€â”€
    'excavar':          ('pala', 'picota', 'carretilla'),
    'cavar':            ('pala', 'picota', 'carretilla'),
    'zanja':            ('pala', 'picota', 'carretilla'),
    'pala':             ('pala', 'punta'),
    'picota':           ('picota', 'jardinera'),
    'carretilla':       ('carretilla', 'acero'),
    # Palanca manual para remover tierra compacta, piedras o demoler. En Chile
    # suele pedirse como "chuzo" o "barretín", aunque el catálogo la nombra
    # como barreta.
    'chuzo':            ('barreta', 'acero'),
    'barretin':         ('barreta', 'acero'),
    'palanca fierro':   ('barreta', 'acero'),
    'palanca acero':    ('barreta', 'acero'),
    'fierro palanca':   ('barreta', 'acero'),
    'amarras jardin':   ('amarras', 'plantas'),
    'amarras plantas':  ('amarras', 'plantas'),
    'sujetar plantas':  ('amarras', 'plantas'),
    'amarrar tutor':    ('amarras', 'plantas'),

    # ── Gasfitería / grifería ──
    'grifo':            ('combinacion', 'lavaplatos', 'monomando'),
    'griferia':         ('combinacion', 'lavaplatos', 'monomando'),
    'llave agua':       ('combinacion', 'lavaplatos', 'monomando'),
    'canilla':          ('combinacion', 'lavaplatos', 'monomando'),
    'grifo lavamanos':  ('monomando', 'lavamanos'),
    'llave cocina':     ('combinacion', 'lavaplatos'),
    'llave lavamanos':  ('monomando', 'lavamanos'),

    # Electricidad cotidiana.
    'enchufe':          ('tomacorriente',),
    'toma corriente':   ('tomacorriente',),
    'tomacorriente':    ('enchufe',),
    'caja estanca':     ('conector', 'estanco'),

    # ── Fijaciones ──
    'bulón':            ('perno', 'hexagonal'),
    'bulon':            ('perno', 'hexagonal'),
    'perno':            ('perno', 'hexagonal', 'tornillo'),
    'tirafondo':        ('tornillo',),
    'tornillo':         ('tornillo', 'perno'),
    'fijacion':         ('tornillo', 'perno', 'clavo', 'anclaje'),
    'ancla':            ('anclaje', 'fijacion'),

    # ── Pintura ──
    'pintura':          ('pintura', 'latex', 'esmalte'),
    'latex':            ('pintura', 'latex', 'esmalte'),
    'oleo':             ('pintura', 'latex', 'esmalte'),
    'tempera':          ('latex',),
    'tineta':           ('pintura', 'latex'),
    'tarro pintura':    ('pintura', 'latex', 'esmalte'),
    'barnizar':         ('barniz',),
    'lacar':            ('barniz',),
    'vitrificar':       ('barniz',),
    'proteger madera':  ('barniz',),
    'impermeabilizar':  ('membrana', 'impermeable'),
    'impermeabilizante': ('membrana', 'impermeable'),
    'sello humedad':    ('membrana', 'impermeable'),
    'sellante':         ('silicona',),
    'sellar':           ('silicona',),
    # Necesidades de reparación de superficie. Permiten buscar por el
    # problema del cliente aun cuando no conozca el nombre comercial.
    'tapar':            ('pasta', 'retape', 'masilla'),
    'resanar':          ('pasta', 'retape', 'masilla'),
    'grieta':           ('pasta', 'retape', 'masilla'),
    'grietas':          ('pasta', 'retape', 'masilla'),
    'agujero':          ('pasta', 'retape', 'masilla'),
    'agujeros':         ('pasta', 'retape', 'masilla'),
    'filtracion':       ('sellador', 'silicona', 'membrana'),
    'filtraciones':     ('sellador', 'silicona', 'membrana'),
    'gotera':           ('sellador', 'silicona', 'membrana'),
    'goteras':          ('sellador', 'silicona', 'membrana'),

    # ── Madera ──
    'tabla':            ('pino', 'dimensionado', 'tablero'),
    'tablon':           ('pino', 'dimensionado', 'tablero'),
    'liston':           ('pino', 'dimensionado'),
    'viga':             ('pino', 'dimensionado'),
    'madera':           ('pino', 'dimensionado', 'tablero'),

    # ── Cerámica / revestimientos ──
    'azulejo':          ('ceramica', 'porcelanato'),
    'baldosa':          ('ceramica', 'porcelanato'),
    'palmeta':          ('ceramica', 'porcelanato'),
    'pegar azulejo':    ('adhesivo', 'ceramico'),
    'pegar ceramica':   ('adhesivo', 'ceramico'),
    'pegamento ceramica': ('adhesivo', 'ceramico'),
    # Adhesivos. "Pegamento" por sí solo no implica adhesivo cerámico:
    # la superficie o la reparación debe decidir la familia correcta.
    'pegamento':        ('adhesivo',),
    'ashedivo':         ('adhesivo',),
    'cola blanca':      ('cola fria', 'adhesivo', 'madera'),
    'cola madera':      ('cola fria', 'adhesivo', 'madera'),
    'pegamento madera': ('adhesivo', 'madera'),
    'sikabond 232':     ('adhesivo', 'cola fria', 'madera', 'profesional'),
    'agorex madera':    ('adhesivo', 'cola fria', 'madera', 'profesional'),
    'super glue':       ('adhesivo', 'instantaneo'),
    'pegamento instantaneo': ('adhesivo', 'instantaneo'),
    'pegar zapatilla':  ('adhesivo', 'calzado'),
    'pegar zapato':     ('adhesivo', 'calzado'),
    'pegar suela':      ('adhesivo', 'calzado'),
    'reparar cano':     ('masilla', 'epoxica', 'poxilina'),
    'tapar cano':       ('masilla', 'epoxica', 'poxilina'),
    'pegar metal':      ('adhesivo', 'epoxico'),
    'unir metal':       ('adhesivo', 'epoxico'),
    'pegar moldura':    ('adhesivo', 'montaje'),
    'pegar zocalo':     ('adhesivo', 'montaje'),
    'pegar cablecanal': ('adhesivo', 'montaje'),
    'pegar cuero':      ('adhesivo', 'contacto'),
    'junta ceramica':   ('frague',),
    'rellenar junta':   ('frague',),
    'fraguar':          ('frague',),
    'juntura':          ('frague',),
    'rejunte':          ('frague',),

    # ── Baño / sanitarios ──
    'inodoro':          ('sanitario',),
    'excusado':         ('sanitario',),
    'wc':               ('sanitario',),
    'taza bano':        ('sanitario',),
    'vanitorio':        ('mueble', 'lavamanos'),
    'regadera':         ('ducha', 'kit'),
    'tina':             ('ducha', 'kit'),
    'ducha telefono':   ('ducha', 'kit'),

    # ── Clavo ──
    'clavo':            ('clavo', 'corriente'),
    'punta':            ('clavo', 'corriente'),
    'puntilla':         ('clavo', 'corriente'),

    # ── Lija ──
    'lijar':            ('lija',),
    'lija':             ('lija',),
    'papel lija':       ('lija',),

    # ── Escuadras ──
    'mensula':          ('escuadra',),
    'soporte':          ('escuadra',),
    'bracket':          ('escuadra',),
}


# Palabra que debe estar presente en el producto cuando un sinónimo puede
# coincidir accidentalmente con otra categoría (por ejemplo, "métrica" en un
# perno no convierte ese perno en una cinta métrica).
ANCLAS_SEMANTICAS: dict[str, tuple[str, ...]] = {
    'flexometro': ('cinta',),
    'wincha': ('cinta',),
    'huincha': ('cinta',),
    'chuzo': ('barreta',),
    'metro': ('cinta',),
    'medir': ('cinta',),
    'perforadora': ('taladro',),
    'perforar': ('taladro',),
    'rotomartillo': ('taladro',),
    'combo': ('martillo',),
    'mazo': ('martillo',),
    'serrucho': ('sierra',),
    'inodoro': ('sanitario',),
    'excusado': ('sanitario',),
    'wc': ('sanitario',),
}


def anclas_semanticas(palabras):
    """Devuelve términos que deben aparecer en resultados de un sinónimo."""
    return {
        ancla
        for palabra in palabras
        for ancla in ANCLAS_SEMANTICAS.get(_normalizar(palabra), ())
    }


# ---------------------------------------------------------------------------
# 2. CONCEPTOS RELACIONADOS (intenciones → palabras de catálogo)
#
# Cuando varias palabras juntas forman una intención, se inyectan estas
# palabras adicionales como boost contextual.
# ---------------------------------------------------------------------------

CONCEPTOS_RELACIONADOS: list[tuple[tuple[str, ...], tuple[str, ...]]] = [
    # (palabras clave que deben aparecer juntas, expansiones)
    (('colgar', 'cuadro'),      ('taladro', 'tornillo', 'fijacion')),
    (('colgar', 'repisa'),      ('taladro', 'escuadra', 'tornillo', 'tablero')),
    (('pintar', 'pared'),       ('pintura', 'latex', 'esmalte')),
    (('pintar', 'muro'),        ('pintura', 'latex', 'esmalte')),
    (('pintar', 'pieza'),       ('pintura', 'latex', 'esmalte')),
    (('pintar', 'fachada'),     ('pintura', 'fachada', 'hidrorrepelente')),
    (('arreglar', 'bano'),      ('ceramica', 'adhesivo', 'frague', 'sanitario')),
    (('renovar', 'bano'),       ('ceramica', 'adhesivo', 'frague', 'sanitario')),
    (('instalar', 'ceramica'),  ('adhesivo', 'frague', 'separador', 'ceramica')),
    (('armar', 'mueble'),       ('tornillo', 'pino', 'tablero', 'taladro')),
    (('armar', 'estante'),      ('tornillo', 'pino', 'tablero', 'escuadra')),
    (('hacer', 'repisa'),       ('tablero', 'escuadra', 'tornillo', 'barniz')),
    (('reparar', 'fuga'),       ('combinacion', 'lavaplatos', 'monomando', 'silicona')),
    (('cambiar', 'llave'),      ('combinacion', 'lavaplatos', 'monomando')),
    (('pintar', 'piscina'),     ('pintura', 'piscina', 'caucho')),
]


def expandir_consulta(palabras: list[str]) -> tuple[list[str], set[str]]:
    """Expande una lista de palabras tokenizadas con sinónimos ferreteros.

    Retorna:
        (palabras_expandidas, sinonimos_agregados)
        - palabras_expandidas: lista original + sinónimos (sin duplicados, orden estable).
        - sinonimos_agregados: set de palabras que fueron añadidas por sinónimo o concepto.
          Sirve para que el buscador aplique un scoring diferenciado (menor que las originales).
    """
    originales = set(palabras)
    agregados: set[str] = set()

    # ── Expansión por sinónimos directos ──
    for palabra in palabras:
        normalizada = _normalizar(palabra)
        if normalizada in SINONIMOS:
            for sinonimo in SINONIMOS[normalizada]:
                if sinonimo not in originales:
                    agregados.add(sinonimo)

    # ── Expansión por frases de dos palabras ──
    texto_completo = ' '.join(_normalizar(p) for p in palabras)
    for frase, sinonimos in SINONIMOS.items():
        if ' ' in frase and frase in texto_completo:
            for sinonimo in sinonimos:
                if sinonimo not in originales:
                    agregados.add(sinonimo)

    # ── Expansión por conceptos relacionados ──
    palabras_norm = {_normalizar(p) for p in palabras}
    for claves, expansiones in CONCEPTOS_RELACIONADOS:
        if all(any(c in p for p in palabras_norm) for c in claves):
            for expansion in expansiones:
                if expansion not in originales:
                    agregados.add(expansion)

    # Construir lista final: originales primero, luego sinónimos
    resultado = list(palabras)
    for sinonimo in sorted(agregados):
        if sinonimo not in originales:
            resultado.append(sinonimo)

    return resultado, agregados
