import { bootstrapApplication } from '@angular/platform-browser';
import { EditorComponent } from './app/features/editor/editor.component';

bootstrapApplication(EditorComponent).catch((error: unknown) => console.error(error));
