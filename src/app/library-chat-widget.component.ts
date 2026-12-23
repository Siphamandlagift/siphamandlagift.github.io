import { ChangeDetectionStrategy, Component, effect, ElementRef, inject, OnDestroy, signal, viewChild } from '@angular/core';
import { CommonModule } from '@angular/common';
import { FormsModule } from '@angular/forms';
import { StudentDataService } from './student-data.service';
import { LibraryResourceRecord, TrainingManagerDataService } from './training-manager-data.service';

type ChatLanguage = 'en' | 'zu' | 'st' | 'xh';
type ChatBubbleFrom = 'bot' | 'user' | 'staff';
type ChatBubble = { id: string; from: ChatBubbleFrom; text: string };
type ChatIntent = 'person' | 'suggest' | 'resources' | 'borrow' | 'greeting';

const LANGUAGE_LABELS: Record<ChatLanguage, string> = {
  en: 'English',
  zu: 'isiZulu',
  st: 'Sesotho',
  xh: 'isiXhosa',
};

type ChatStrings = {
  title: string;
  placeholder: string;
  greeting: string;
  fallback: string;
  escalateConfirmed: string;
  escalateError: string;
  sendError: string;
  declineAck: string;
  resourcesAnswer: string;
  suggestIntro: string;
  suggestNone: string;
  borrowAnswer: string;
  quickResources: string;
  quickSuggest: string;
  quickPerson: string;
  yes: string;
  no: string;
  send: string;
  staff: string;
  openLabel: string;
};

// Best-effort isiZulu/Sesotho/isiXhosa phrasing — written without a fluent reviewer, so have a
// native speaker check the wording before relying on it with real students. The English strings
// (and the comments above each language block in INTENT_KEYWORDS) say what each one means.
const STRINGS: Record<ChatLanguage, ChatStrings> = {
  en: {
    title: 'Library Help',
    placeholder: 'Type a message…',
    greeting: "Hi! I'm the Library Help assistant, here any time, day or night. Ask me where to find resources, for a book suggestion, or anything else about the library.",
    fallback: "I'm not sure about that one yet. Would you like me to pass this on to the library team?",
    escalateConfirmed: "I've passed this on to our library team — they'll reply here.",
    escalateError: "Sorry, I couldn't reach the library team just now — please try again in a moment.",
    sendError: "Sorry, that didn't send — please try again.",
    declineAck: 'No problem — ask me anything else about the library.',
    resourcesAnswer: 'You can browse and search the full Catalog and Digital Repository on the Library page — search by title, author or topic.',
    suggestIntro: 'You might like:',
    suggestNone: "I couldn't find a close match yet. Try picking a few interests on the Library page, or ask the library team directly.",
    borrowAnswer: "Checkout terms can vary by item — see each book's own page in the Catalog. For anything specific, the library team can help.",
    quickResources: 'Where can I find resources?',
    quickSuggest: 'Suggest a book for me',
    quickPerson: 'Talk to a person',
    yes: 'Yes, please',
    no: 'No thanks',
    send: 'Send',
    staff: 'Library team',
    openLabel: 'Open Library Help chat',
  },
  zu: {
    title: 'Usizo Lomtapo Wolwazi',
    placeholder: 'Bhala umlayezo…',
    greeting: 'Sawubona! Ngingumsizi Womtapo Wolwazi, ngikhona noma kunini. Ungangibuza ukuthi ungathola kuphi izinsiza, ucela ukuphakanyiswa kwencwadi, noma noma yini enye.',
    fallback: 'Angiqiniseki ngalokho okwamanje. Ungathanda ukuba ngikudlulisele kwithimba lomtapo wolwazi?',
    escalateConfirmed: 'Sengikudlulisele kwithimba lomtapo wolwazi — bazophendula lapha.',
    escalateError: 'Uxolo, angikwazanga ukufinyelela kwithimba lomtapo wolwazi njengamanje — zama futhi maduze.',
    sendError: 'Uxolo, lokho akuthunyelwanga — zama futhi.',
    declineAck: 'Akunankinga — ungangibuza noma yini enye emayelana nomtapo wolwazi.',
    resourcesAnswer: 'Ungasesha ikhathalogu ne-Digital Repository ekhasini Lomtapo Wolwazi — sesha ngesihloko, umbhali noma isihloko sendaba.',
    suggestIntro: 'Mhlawumbe uzothanda:',
    suggestNone: 'Angikatholi okufanayo okwamanje. Zama ukukhetha izintshisekelo ekhasini Lomtapo Wolwazi, noma ubuze ithimba lomtapo wolwazi ngqo.',
    borrowAnswer: 'Imibandela yokuboleka iyahluka ngokwencwadi ngayinye — bheka ikhasi lencwadi ngayinye ekhathalogwini. Uma udinga imininingwane eqondile, buza ithimba lomtapo wolwazi.',
    quickResources: 'Ngingazithola kuphi izinsiza?',
    quickSuggest: 'Ngiphakamisele incwadi',
    quickPerson: 'Ngifuna ukukhuluma nomuntu',
    yes: 'Yebo, ngicela',
    no: 'Cha, ngiyabonga',
    send: 'Thumela',
    staff: 'Ithimba Lomtapo Wolwazi',
    openLabel: 'Vula ingxoxo yoSizo Lomtapo',
  },
  st: {
    title: 'Thuso ea Laebrari',
    placeholder: 'Ngola molaetsa…',
    greeting: "Dumela! Ke mothusi oa Thuso ea Laebrari, ke teng neng kapa neng. O ka mpotsa moo o ka fumanang lisebelisoa teng, khothaletso ea buka, kapa ntho leha e le efe e 'ngoe.",
    fallback: 'Ha ke na bonnete ba seo hajoale. Na o ka rata hore ke fetisetse sena ho sehlopha sa laebrari?',
    escalateConfirmed: 'Ke se ke fetiselitse sehlopheng sa laebrari — ba tla araba mona.',
    escalateError: "Tšoarelo, ha ke khone ho fihlella sehlopha sa laebrari hona joale — leka hape ka mor'a nakoana.",
    sendError: 'Tšoarelo, seo ha sea ka sa romelloa — leka hape.',
    declineAck: "Ha ho bothata — mpotse ntho leha e le efe e 'ngoe e amanang le laebrari.",
    resourcesAnswer: "O ka batla ka k'hathalogo le Digital Repository leqepheng la Laebrari — batla ka sehlooho, sengoli kapa taba.",
    suggestIntro: "O ka 'na oa rata:",
    suggestNone: "Ha ke e-s'o fumane se tšoanang le seo hajoale. Leka ho khetha lithahasello leqepheng la Laebrari, kapa o botse sehlopha sa laebrari ka kotloloho.",
    borrowAnswer: "Melao ea ho adima e fapana ho ea ka buka e 'ngoe le e 'ngoe — sheba leqephe la buka eo k'hathalogong. Haeba o hloka lintlha tse khethehileng, botsa sehlopha sa laebrari.",
    quickResources: 'Nka fumana lisebelisoa kae?',
    quickSuggest: 'Nkhothaletse buka',
    quickPerson: 'Ke batla ho bua le motho',
    yes: 'E, ka kopo',
    no: 'Tjhe, kea leboha',
    send: 'Romela',
    staff: 'Sehlopha sa Laebrari',
    openLabel: 'Bula puisano ea Thuso ea Laebrari',
  },
  xh: {
    title: 'Uncedo lweThala leeNcwadi',
    placeholder: 'Bhala umyalezo…',
    greeting: 'Molo! Ndingumncedi weThala leeNcwadi, ndikhona nanini na. Ungandibuza ukuba ungazifumana phi izixhobo, iingcebiso zeencwadi, okanye nantoni na enye.',
    fallback: 'Andiqinisekanga ngoko okwangoku. Ungathanda ukuba ndikudlulisele kwiqela lethala leencwadi?',
    escalateConfirmed: 'Sendikudlulisele kwiqela lethala leencwadi — baza kuphendula apha.',
    escalateError: 'Uxolo, andikwazanga ukufikelela kwiqela lethala leencwadi ngoku — zama kwakhona kamva.',
    sendError: 'Uxolo, oko akuthunyelwanga — zama kwakhona.',
    declineAck: 'Akukho ngxaki — ndibuze nantoni na enye malunga nethala leencwadi.',
    resourcesAnswer: 'Ungakhangela kwikhathalogu ne-Digital Repository kwiphepha leThala leeNcwadi — khangela ngesihloko, umbhali okanye umxholo.',
    suggestIntro: 'Usenokuthanda:',
    suggestNone: 'Andikafumani nto ifanayo okwangoku. Zama ukukhetha izinto onomdla kuzo kwiphepha leThala leeNcwadi, okanye ubuze iqela lethala leencwadi ngokuthe ngqo.',
    borrowAnswer: 'Imigaqo yokuboleka iyahluka ngokwencwadi nganye — jonga iphepha lencwadi leyo kwikhathalogu. Ukuba ufuna inkcukacha ezithile, buza iqela lethala leencwadi.',
    quickResources: 'Ndingazifumana phi izixhobo?',
    quickSuggest: 'Ndicebise ngencwadi',
    quickPerson: 'Ndifuna ukuthetha nomntu',
    yes: 'Ewe, enkosi',
    no: 'Hayi, enkosi',
    send: 'Thumela',
    staff: 'Iqela leThala leeNcwadi',
    openLabel: 'Vula incoko yoNcedo lweThala',
  },
};

// Matched as plain lowercase substrings against whatever the student typed, in ANY of the 4
// languages at once (not just the one currently selected in the UI) — a student may well type in
// a different language than the toggle shows, or mix languages. Checked in the array order below
// (person first) so an explicit "I want a human" always wins over a weaker topic match.
const INTENT_KEYWORDS: Record<ChatIntent, string[]> = {
  person: [
    'person', 'human', 'staff', 'agent', 'librarian', 'talk to someone', 'speak to someone', 'real person', 'talk to a person',
    'umuntu', 'isisebenzi', 'khuluma nomuntu', 'ngifuna ukukhuluma',
    'motho', 'mosebeletsi', 'bua le motho', 'ke batla ho bua',
    'umntu', 'umsebenzi', 'thetha nomntu', 'ndifuna ukuthetha',
  ],
  suggest: [
    'suggest', 'recommend', 'suggestion', 'recommendation', 'what should i read',
    'phakamisa', 'ncoma', 'phakamisele',
    'khothaletso', 'nkhothaletse', 'ntlhahisetsa',
    'cebisa', 'ngcebiso', 'ndicebise',
  ],
  resources: [
    'where', 'find', 'resource', 'book', 'books', 'catalog', 'catalogue', 'search', 'library',
    'ngithola kuphi', 'izinsiza', 'incwadi', 'ikhathalogu', 'umtapo',
    'ke fumana kae', 'buka', "k'hathalogo", 'laebrari', 'lisebelisoa',
    'ndingafumana phi', 'izixhobo', 'ithala',
  ],
  borrow: [
    'borrow', 'checkout', 'check out', 'loan', 'overdue', 'fine', 'how many books',
    'boleka', 'ukuboleka',
    'adima', 'kadima',
  ],
  greeting: [
    'hi', 'hello', 'hey', 'good morning', 'good afternoon', 'good evening',
    'sawubona', 'sanibonani', 'yebo',
    'dumela', 'lumela', 'thobela',
    'molo', 'molweni',
  ],
};

const INTENT_ORDER: ChatIntent[] = ['person', 'suggest', 'resources', 'borrow', 'greeting'];

// A floating, bottom-right 24/7 chat widget for the Library Help assistant — fully local keyword
// matching (see INTENT_KEYWORDS), no external AI API, matching the same "smart local, not a real
// LLM" choice already made for the Library search/recommendations feature. Unrecognised queries
// (or an explicit request for a human) escalate to a LibraryHelpTicketRecord via
// TrainingManagerDataService, which a staff member picks up from the admin Library Help panel.
@Component({
  selector: 'library-chat-widget',
  standalone: true,
  imports: [CommonModule, FormsModule],
  changeDetection: ChangeDetectionStrategy.OnPush,
  template: `
    <div class="chat-widget-root">
      @if (panelOpen()) {
        <section class="chat-widget-panel" role="dialog" aria-label="Library Help chat">
          <header class="chat-widget-header">
            <div class="chat-widget-header-title">{{ strings().title }}</div>
            <div class="chat-widget-lang-switch">
              @for (lang of languages; track lang) {
                <button
                  type="button"
                  class="chat-lang-btn"
                  [class.chat-lang-btn-active]="language() === lang"
                  [attr.aria-pressed]="language() === lang"
                  [title]="languageLabels[lang]"
                  (click)="setLanguage(lang)">{{ lang.toUpperCase() }}</button>
              }
            </div>
            <button type="button" class="chat-widget-close" aria-label="Close chat" (click)="closePanel()">✕</button>
          </header>

          <div class="chat-widget-messages" #messageList>
            @for (bubble of displayMessages(); track bubble.id) {
              <div
                class="chat-bubble"
                [class.chat-bubble-user]="bubble.from === 'user'"
                [class.chat-bubble-staff]="bubble.from === 'staff'"
                [class.chat-bubble-bot]="bubble.from === 'bot'">
                @if (bubble.from === 'staff') {
                  <span class="chat-bubble-label">{{ strings().staff }}</span>
                }
                <p>{{ bubble.text }}</p>
              </div>
            }

            @if (awaitingEscalateConfirm()) {
              <div class="chat-quick-replies">
                <button type="button" (click)="confirmEscalate()">{{ strings().yes }}</button>
                <button type="button" (click)="declineEscalate()">{{ strings().no }}</button>
              </div>
            }
          </div>

          @if (!isEscalated() && !awaitingEscalateConfirm()) {
            <div class="chat-quick-replies chat-quick-replies-static">
              <button type="button" (click)="sendQuickReply('resources')">{{ strings().quickResources }}</button>
              <button type="button" (click)="sendQuickReply('suggest')">{{ strings().quickSuggest }}</button>
              <button type="button" (click)="sendQuickReply('person')">{{ strings().quickPerson }}</button>
            </div>
          }

          <form class="chat-widget-input" (submit)="$event.preventDefault(); send()">
            <input
              type="text"
              [ngModel]="draft()"
              (ngModelChange)="draft.set($event)"
              name="chatDraft"
              [placeholder]="strings().placeholder"
              [disabled]="sending()" />
            <button type="submit" [disabled]="sending() || !draft().trim()">{{ strings().send }}</button>
          </form>
        </section>
      }

      <button type="button" class="chat-widget-toggle" [attr.aria-label]="strings().openLabel" (click)="togglePanel()">
        @if (hasUnseenStaffReply() && !panelOpen()) {
          <span class="chat-widget-badge" aria-hidden="true"></span>
        }
        @if (panelOpen()) {
          <svg width="22" height="22" viewBox="0 0 24 24" fill="none" aria-hidden="true"><path d="M6 6l12 12M6 18 18 6" stroke="currentColor" stroke-width="2" stroke-linecap="round"/></svg>
        } @else {
          <svg width="24" height="24" viewBox="0 0 24 24" fill="none" aria-hidden="true"><path d="M4 5.5A2.5 2.5 0 0 1 6.5 3h11A2.5 2.5 0 0 1 20 5.5v8A2.5 2.5 0 0 1 17.5 16H10l-4.5 4v-4H6.5A2.5 2.5 0 0 1 4 13.5v-8Z" stroke="currentColor" stroke-width="1.8" stroke-linejoin="round"/></svg>
        }
      </button>
    </div>
  `,
  styles: [`
    :host { display: contents; }

    .chat-widget-root {
      position: fixed;
      right: 1.25rem;
      bottom: 1.25rem;
      z-index: 900;
      display: flex;
      flex-direction: column;
      align-items: flex-end;
      gap: 0.75rem;
    }

    .chat-widget-toggle {
      width: 3.25rem;
      height: 3.25rem;
      min-width: 3.25rem;
      border-radius: 999px;
      border: none;
      background: #4f46e5;
      color: #fff;
      display: flex;
      align-items: center;
      justify-content: center;
      cursor: pointer;
      box-shadow: 0 10px 25px rgba(15, 23, 42, 0.3);
      position: relative;
    }

    .chat-widget-toggle:hover { background: #4338ca; }

    .chat-widget-badge {
      position: absolute;
      top: 0.15rem;
      right: 0.15rem;
      width: 0.65rem;
      height: 0.65rem;
      border-radius: 999px;
      background: #ef4444;
      border: 2px solid #fff;
    }

    .chat-widget-panel {
      width: min(22rem, calc(100vw - 2rem));
      height: min(30rem, calc(100vh - 7rem));
      display: flex;
      flex-direction: column;
      background: #ffffff;
      border-radius: 16px;
      box-shadow: 0 20px 50px rgba(15, 23, 42, 0.3);
      overflow: hidden;
    }

    .chat-widget-header {
      display: flex;
      align-items: center;
      gap: 0.5rem;
      padding: 0.75rem 0.85rem;
      background: #4f46e5;
      color: #fff;
    }

    .chat-widget-header-title {
      font-weight: 600;
      font-size: 0.9rem;
      flex: 1;
      min-width: 0;
      overflow: hidden;
      text-overflow: ellipsis;
      white-space: nowrap;
    }

    .chat-widget-lang-switch {
      display: flex;
      gap: 0.25rem;
    }

    .chat-lang-btn {
      border: 1px solid rgba(255, 255, 255, 0.5);
      background: transparent;
      color: #fff;
      border-radius: 6px;
      font-size: 0.65rem;
      padding: 0.15rem 0.35rem;
      cursor: pointer;
    }

    .chat-lang-btn-active {
      background: #fff;
      color: #4f46e5;
      border-color: #fff;
    }

    .chat-widget-close {
      border: none;
      background: transparent;
      color: #fff;
      cursor: pointer;
      font-size: 0.85rem;
      line-height: 1;
      padding: 0.2rem;
    }

    .chat-widget-messages {
      flex: 1;
      min-height: 0;
      overflow-y: auto;
      padding: 0.75rem;
      display: flex;
      flex-direction: column;
      gap: 0.5rem;
      background: #f8fafc;
    }

    .chat-bubble {
      max-width: 85%;
      padding: 0.5rem 0.7rem;
      border-radius: 12px;
      font-size: 0.82rem;
      line-height: 1.35;
    }

    .chat-bubble p {
      margin: 0;
      white-space: pre-line;
    }

    .chat-bubble-label {
      display: block;
      font-size: 0.65rem;
      font-weight: 600;
      opacity: 0.7;
      margin-bottom: 0.15rem;
    }

    .chat-bubble-bot, .chat-bubble-staff {
      align-self: flex-start;
      background: #e2e8f0;
      color: #0f172a;
      border-bottom-left-radius: 2px;
    }

    .chat-bubble-staff {
      background: #dbeafe;
    }

    .chat-bubble-user {
      align-self: flex-end;
      background: #4f46e5;
      color: #fff;
      border-bottom-right-radius: 2px;
    }

    .chat-quick-replies {
      display: flex;
      flex-wrap: wrap;
      gap: 0.4rem;
    }

    .chat-quick-replies-static {
      padding: 0 0.75rem 0.5rem;
    }

    .chat-quick-replies button {
      border: 1px solid #c7d2fe;
      background: #eef2ff;
      color: #3730a3;
      border-radius: 999px;
      padding: 0.3rem 0.65rem;
      font-size: 0.75rem;
      cursor: pointer;
    }

    .chat-quick-replies button:hover {
      background: #e0e7ff;
    }

    .chat-widget-input {
      display: flex;
      gap: 0.4rem;
      padding: 0.6rem 0.75rem;
      border-top: 1px solid #e2e8f0;
      background: #fff;
    }

    .chat-widget-input input {
      flex: 1;
      min-width: 0;
      border: 1px solid #cbd5e1;
      border-radius: 10px;
      padding: 0.45rem 0.6rem;
      font-size: 0.82rem;
    }

    .chat-widget-input button {
      border: none;
      background: #4f46e5;
      color: #fff;
      border-radius: 10px;
      padding: 0.45rem 0.8rem;
      font-size: 0.8rem;
      cursor: pointer;
    }

    .chat-widget-input button:disabled {
      opacity: 0.5;
      cursor: default;
    }

    @media (max-width: 480px) {
      .chat-widget-root { right: 0.75rem; bottom: 0.75rem; }
      .chat-widget-panel { width: calc(100vw - 1.5rem); }
    }
  `],
})
export class LibraryChatWidgetComponent implements OnDestroy {
  private readonly studentData = inject(StudentDataService);
  private readonly managerData = inject(TrainingManagerDataService);
  private readonly messageListRef = viewChild<ElementRef<HTMLDivElement>>('messageList');

  readonly languages: ChatLanguage[] = ['en', 'zu', 'st', 'xh'];
  readonly languageLabels = LANGUAGE_LABELS;
  readonly language = signal<ChatLanguage>('en');
  readonly strings = () => STRINGS[this.language()];

  readonly panelOpen = signal(false);
  readonly bubbles = signal<ChatBubble[]>([]);
  readonly draft = signal('');
  readonly awaitingEscalateConfirm = signal(false);
  readonly sending = signal(false);

  private pendingEscalateText = '';
  private mirroredReplyCount = 0;
  private hasSeededTicketHistory = false;
  private pollHandle: ReturnType<typeof setInterval> | null = null;

  readonly activeOpenTicket = () => {
    const open = this.managerData.libraryHelpTickets().filter((ticket) => ticket.status === 'open');
    if (!open.length) {
      return null;
    }
    // Ticket ids embed Date.now() as a fixed-width suffix, so a plain string compare picks the
    // most recently created one — same trick used for sorting elsewhere in this app.
    return open.reduce((latest, ticket) => (ticket.id > latest.id ? ticket : latest));
  };

  readonly isEscalated = () => this.activeOpenTicket() !== null;

  readonly displayMessages = () => this.bubbles();

  readonly hasUnseenStaffReply = () => {
    const ticket = this.activeOpenTicket();
    if (!ticket || !ticket.replies.length) {
      return false;
    }
    const lastReply = ticket.replies[ticket.replies.length - 1];
    if (lastReply.authorType !== 'contact') {
      return false;
    }
    try {
      const seen = Number(localStorage.getItem(`library-chat-last-seen-${ticket.id}`) ?? '0');
      return ticket.replies.length > seen;
    } catch {
      return false;
    }
  };

  constructor() {
    effect(() => {
      const ticket = this.activeOpenTicket();
      if (!ticket) {
        return;
      }

      if (!this.hasSeededTicketHistory) {
        this.hasSeededTicketHistory = true;
        const seeded: ChatBubble[] = [...this.bubbles(), { id: `${ticket.id}-body`, from: 'user', text: ticket.body }];
        for (const reply of ticket.replies) {
          seeded.push({ id: reply.id, from: reply.authorType === 'student' ? 'user' : 'staff', text: reply.body });
        }
        this.bubbles.set(seeded);
        this.mirroredReplyCount = ticket.replies.length;
        return;
      }

      if (ticket.replies.length > this.mirroredReplyCount) {
        const newReplies = ticket.replies.slice(this.mirroredReplyCount);
        this.mirroredReplyCount = ticket.replies.length;
        for (const reply of newReplies) {
          // A 'student' reply here is our own, already shown optimistically — only a staff
          // reply (arriving via the poll below) needs mirroring in.
          if (reply.authorType === 'contact') {
            this.addBubble('staff', reply.body);
          }
        }
      }
    });

    effect(() => {
      if (!this.activeOpenTicket() && this.bubbles().length === 0) {
        this.bubbles.set([{ id: 'greeting', from: 'bot', text: this.strings().greeting }]);
      }
    });

    effect(() => {
      this.bubbles();
      queueMicrotask(() => {
        const element = this.messageListRef()?.nativeElement;
        if (element) {
          element.scrollTop = element.scrollHeight;
        }
      });
    });
  }

  ngOnDestroy() {
    this.stopPolling();
  }

  togglePanel() {
    const next = !this.panelOpen();
    this.panelOpen.set(next);
    if (next) {
      this.markRepliesSeen();
      this.startPolling();
    } else {
      this.stopPolling();
    }
  }

  closePanel() {
    this.panelOpen.set(false);
    this.stopPolling();
  }

  setLanguage(language: ChatLanguage) {
    this.language.set(language);
  }

  sendQuickReply(kind: 'resources' | 'suggest' | 'person') {
    const text = kind === 'resources' ? this.strings().quickResources
      : kind === 'suggest' ? this.strings().quickSuggest
      : this.strings().quickPerson;

    const ticket = this.activeOpenTicket();
    if (ticket) {
      this.sendReplyToTicket(ticket.id, text);
      return;
    }

    this.addBubble('user', text);

    if (kind === 'person') {
      this.escalate(text);
      return;
    }
    if (kind === 'resources') {
      this.addBubble('bot', this.strings().resourcesAnswer);
      return;
    }
    this.respondWithSuggestions(text);
  }

  confirmEscalate() {
    this.awaitingEscalateConfirm.set(false);
    this.addBubble('user', this.strings().yes);
    this.escalate(this.pendingEscalateText);
  }

  declineEscalate() {
    this.awaitingEscalateConfirm.set(false);
    this.pendingEscalateText = '';
    this.addBubble('user', this.strings().no);
    this.addBubble('bot', this.strings().declineAck);
  }

  send() {
    const text = this.draft().trim();
    if (!text || this.sending()) {
      return;
    }
    this.draft.set('');

    const ticket = this.activeOpenTicket();
    if (ticket) {
      this.addBubble('user', text);
      this.sendReplyToTicket(ticket.id, text);
      return;
    }

    this.addBubble('user', text);

    if (this.awaitingEscalateConfirm()) {
      this.awaitingEscalateConfirm.set(false);
      const lower = text.toLowerCase();
      const isDecline = ['no', 'cha', 'tjhe', 'hayi', 'aikhona'].some((word) => lower.includes(word));
      if (isDecline) {
        this.pendingEscalateText = '';
        this.addBubble('bot', this.strings().declineAck);
      } else {
        this.escalate(this.pendingEscalateText || text);
      }
      return;
    }

    this.respondAsBot(text);
  }

  private respondAsBot(text: string) {
    const intent = this.matchIntent(text);

    if (intent === 'person') {
      this.escalate(text);
      return;
    }
    if (intent === 'greeting') {
      this.addBubble('bot', this.strings().greeting);
      return;
    }
    if (intent === 'resources') {
      this.addBubble('bot', this.strings().resourcesAnswer);
      return;
    }
    if (intent === 'borrow') {
      this.addBubble('bot', this.strings().borrowAnswer);
      return;
    }
    if (intent === 'suggest') {
      this.respondWithSuggestions(text);
      return;
    }

    // Unrecognised — offer to escalate rather than leaving the student stuck.
    this.pendingEscalateText = text;
    this.awaitingEscalateConfirm.set(true);
    this.addBubble('bot', this.strings().fallback);
  }

  private respondWithSuggestions(text: string) {
    const matches = this.suggestResources(text);
    if (matches.length) {
      const list = matches.map((resource) => `• ${resource.title}`).join('\n');
      this.addBubble('bot', `${this.strings().suggestIntro}\n${list}`);
    } else {
      this.addBubble('bot', this.strings().suggestNone);
    }
  }

  private matchIntent(text: string): ChatIntent | null {
    const normalized = text.toLowerCase();
    for (const intent of INTENT_ORDER) {
      if (INTENT_KEYWORDS[intent].some((keyword) => normalized.includes(keyword))) {
        return intent;
      }
    }
    return null;
  }

  private suggestResources(text: string): LibraryResourceRecord[] {
    const normalized = text.toLowerCase();
    const resources = this.managerData.libraryResources();

    const byTopicInMessage = resources.filter((resource) => {
      const classification = resource.classification.trim().toLowerCase();
      return classification.length > 0 && normalized.includes(classification);
    });
    if (byTopicInMessage.length) {
      return byTopicInMessage.slice(0, 3);
    }

    const interests = (this.studentData.settings().libraryInterests ?? []).map((interest) => interest.toLowerCase());
    if (interests.length) {
      const byInterest = resources.filter((resource) => interests.includes(resource.classification.trim().toLowerCase()));
      if (byInterest.length) {
        return byInterest.slice(0, 3);
      }
    }

    return [];
  }

  private escalate(originalText: string) {
    const existing = this.activeOpenTicket();
    if (existing) {
      this.sendReplyToTicket(existing.id, originalText);
      return;
    }

    this.sending.set(true);
    this.managerData.createLibraryHelpTicket({ subject: originalText.slice(0, 80), body: originalText }).subscribe({
      next: () => {
        this.sending.set(false);
        // originalText is already shown as a 'user' bubble by the caller — the new ticket's own
        // body would just duplicate it, so skip the seed-from-ticket branch for this one.
        this.hasSeededTicketHistory = true;
        this.mirroredReplyCount = 0;
        this.addBubble('bot', this.strings().escalateConfirmed);
      },
      error: () => {
        this.sending.set(false);
        this.addBubble('bot', this.strings().escalateError);
      },
    });
  }

  private sendReplyToTicket(ticketId: string, body: string) {
    this.sending.set(true);
    this.managerData.replyToLibraryHelpTicket(ticketId, body).subscribe({
      next: () => {
        this.sending.set(false);
        this.mirroredReplyCount += 1;
      },
      error: () => {
        this.sending.set(false);
        this.addBubble('bot', this.strings().sendError);
      },
    });
  }

  private startPolling() {
    this.stopPolling();
    this.pollHandle = setInterval(() => {
      this.managerData.refreshLibraryHelpTickets().subscribe({ error: () => { /* best-effort poll */ } });
    }, 20000);
  }

  private stopPolling() {
    if (this.pollHandle !== null) {
      clearInterval(this.pollHandle);
      this.pollHandle = null;
    }
  }

  private markRepliesSeen() {
    const ticket = this.activeOpenTicket();
    if (!ticket) {
      return;
    }
    try {
      localStorage.setItem(`library-chat-last-seen-${ticket.id}`, String(ticket.replies.length));
    } catch {
      // Best-effort only — a per-viewer convenience, not critical state.
    }
  }

  private addBubble(from: ChatBubbleFrom, text: string) {
    this.bubbles.update((bubbles) => [...bubbles, { id: `${from}-${Date.now()}-${Math.random().toString(36).slice(2)}`, from, text }]);
  }
}
