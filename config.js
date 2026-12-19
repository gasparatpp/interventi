// IMPOSTAZIONI DELL'APP: modificare solo questo file.
window.CONFIG = {
  // Per sicurezza l'indirizzo del server NON sta qui: arriva con il link di attivazione.
  SERVER_URL: '',

  // Impronta (SHA-256) dell'indirizzo vero del server: l'app si attiva solo con quel server.
  // Da questo numero non si ricava l'indirizzo, quindi puo' stare qui. Vuota = nessun controllo.
  // Se un giorno l'indirizzo del server cambia, va rifatta l'impronta (vedi ISTRUZIONI.md).
  SERVER_IMPRONTA: 'f9182cfdf9c54ff79469cb9702065006408aa06fab78653546ea67a2997722b8',

  // Minuti senza usare l'app dopo i quali chiede di nuovo il PIN
  MINUTI_BLOCCO: 20,

  // Dati stampati in alto su ogni rapporto PDF
  AZIENDA: {
    nome: 'Officina Gasparato C&F SRL',
    righe: [
      'Via XXV Aprile 9 - 31020 Villorba (TV)',
      'P.IVA 00208990267'
    ],
    // logo stampato in alto a sinistra (vuoto = nessun logo)
    logo: 'icona-512.png'
  },

  // Riga stampata in evidenza sotto i dati dell'officina (uguale per le due sezioni)
  AUTORIZZAZIONE: 'Officina Autorizzata Volvo Trucks e Volvo Penta Service',

  // Riga aggiunta sotto i dati dell'officina, diversa per le due sezioni
  RIGA_SEZIONE: {
    P: 'Assistenza Volvo Penta',
    T: 'Assistenza Gasparato C&F SRL'
  },

  // Logo stampato in alto a destra, diverso per le due sezioni (vuoto = nessun logo)
  LOGO_SEZIONE: {
    P: 'logo-penta.png',
    T: 'logo-trucks.png'
  },

  // Frase stampata sopra le firme
  TESTO_FIRMA: 'Il cliente dichiara che i lavori descritti sono stati eseguiti.'
};
