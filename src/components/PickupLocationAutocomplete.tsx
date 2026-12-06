/// <reference types="google.maps" />
import React from 'react';
import { useMapsLibrary } from '@vis.gl/react-google-maps';
import { Loader2, MapPin } from 'lucide-react';
import { Input } from '../../components/ui/input';
import { useAutocompleteSuggestions } from '../hooks/useAutocompleteSuggestions';
import { FIELD_LIMITS } from '../types/marketplace';

interface PickupLocationAutocompleteProps {
  id?: string;
  value: string;
  onChange: (value: string) => void;
  placeholder?: string;
  required?: boolean;
}

export function PickupLocationAutocomplete({
  id = 'listing-pickup',
  value,
  onChange,
  placeholder = 'Start typing campus building, library, or street address...',
  required = true,
}: PickupLocationAutocompleteProps) {
  const placesLib = useMapsLibrary('places');
  const [queryText, setQueryText] = React.useState(value);
  const [dropdownOpen, setDropdownOpen] = React.useState(false);
  const [resolvingPlace, setResolvingPlace] = React.useState(false);
  const containerRef = React.useRef<HTMLDivElement>(null);

  React.useEffect(() => {
    setQueryText(value);
  }, [value]);

  React.useEffect(() => {
    const handleOutside = (event: MouseEvent) => {
      if (
        containerRef.current &&
        !containerRef.current.contains(event.target as Node)
      ) {
        setDropdownOpen(false);
      }
    };
    document.addEventListener('mousedown', handleOutside);
    return () => document.removeEventListener('mousedown', handleOutside);
  }, []);

  const { suggestions, isLoading, error, retry, resetSession } =
    useAutocompleteSuggestions(dropdownOpen ? queryText : '');

  const handleInputChange = (e: React.ChangeEvent<HTMLInputElement>) => {
    const nextVal = e.target.value;
    setQueryText(nextVal);
    onChange(nextVal);
    setDropdownOpen(nextVal.trim().length >= 2);
  };

  const handleSelectSuggestion = async (
    suggestion: google.maps.places.AutocompleteSuggestion
  ) => {
    if (!placesLib || !suggestion.placePrediction) return;
    const prediction = suggestion.placePrediction;
    const fallbackText = prediction.text.text;

    setResolvingPlace(true);
    setDropdownOpen(false);

    try {
      const place = prediction.toPlace();
      await place.fetchFields({
        fields: ['displayName', 'formattedAddress'],
      });

      const resolved =
        place.displayName && place.formattedAddress
          ? place.formattedAddress.startsWith(place.displayName)
            ? place.formattedAddress
            : `${place.displayName}, ${place.formattedAddress}`
          : place.formattedAddress || place.displayName || fallbackText;

      const clipped = resolved.slice(0, FIELD_LIMITS.pickupMax);
      setQueryText(clipped);
      onChange(clipped);
      resetSession();
    } catch (err) {
      const msg = err instanceof Error ? err.message : String(err);
      if (
        msg.includes('RESOURCE_EXHAUSTED') ||
        msg.includes('429') ||
        msg.includes('Quota')
      ) {
        window.dispatchEvent(new CustomEvent('gmp-quota-exceeded'));
      }
      const clipped = fallbackText.slice(0, FIELD_LIMITS.pickupMax);
      setQueryText(clipped);
      onChange(clipped);
      resetSession();
    } finally {
      setResolvingPlace(false);
    }
  };

  return (
    <div ref={containerRef} className="relative">
      <div className="relative">
        <MapPin className="h-4 w-4 text-muted-foreground absolute left-3 top-1/2 -translate-y-1/2 pointer-events-none" />
        <Input
          id={id}
          type="text"
          role="combobox"
          aria-expanded={dropdownOpen && suggestions.length > 0}
          aria-autocomplete="list"
          value={queryText}
          onChange={handleInputChange}
          onFocus={() => {
            if (queryText.trim().length >= 2) {
              setDropdownOpen(true);
            }
          }}
          maxLength={FIELD_LIMITS.pickupMax}
          placeholder={placeholder}
          autoComplete="off"
          required={required}
          className="pl-9 pr-9"
        />
        {(isLoading || resolvingPlace) && (
          <Loader2 className="h-4 w-4 text-muted-foreground animate-spin absolute right-3 top-1/2 -translate-y-1/2 pointer-events-none" />
        )}
      </div>

      {dropdownOpen && (suggestions.length > 0 || error) && (
        <div className="absolute z-50 left-0 right-0 mt-1.5 bg-popover border border-border rounded-lg shadow-lg overflow-hidden">
          {error ? (
            <div className="px-3.5 py-2.5 text-xs text-muted-foreground flex items-center justify-between gap-2">
              <span>Location suggestions unavailable. You can still type your pickup location manually.</span>
              <button
                type="button"
                onClick={retry}
                className="text-primary font-medium underline shrink-0 cursor-pointer"
              >
                Retry
              </button>
            </div>
          ) : (
            <ul role="listbox" className="max-h-60 overflow-y-auto divide-y divide-border/60">
              {suggestions.map((suggestion) => {
                const pred = suggestion.placePrediction;
                if (!pred) return null;
                const mainText = pred.mainText?.text || pred.text.text;
                const secondaryText = pred.secondaryText?.text || '';
                return (
                  <li key={pred.placeId || pred.text.text}>
                    <button
                      type="button"
                      onClick={() => void handleSelectSuggestion(suggestion)}
                      className="w-full text-left px-3.5 py-2.5 hover:bg-muted/70 transition-colors flex items-start gap-2.5 cursor-pointer"
                    >
                      <MapPin className="h-3.5 w-3.5 text-primary mt-0.5 shrink-0" />
                      <div className="min-w-0">
                        <div className="text-sm font-medium text-foreground truncate">
                          {mainText}
                        </div>
                        {secondaryText && (
                          <div className="text-xs text-muted-foreground truncate">
                            {secondaryText}
                          </div>
                        )}
                      </div>
                    </button>
                  </li>
                );
              })}
            </ul>
          )}
        </div>
      )}
    </div>
  );
}
