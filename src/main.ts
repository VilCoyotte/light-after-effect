import { provideAppInitializer, inject } from '@angular/core';
import { bootstrapApplication } from '@angular/platform-browser';
import { EditorComponent } from './app/features/editor/editor.component';
import { I18nService } from './app/core/services/i18n.service';

bootstrapApplication(EditorComponent, {
  providers: [provideAppInitializer(() => inject(I18nService).initialize())],
}).catch((error: unknown) => console.error(error));
