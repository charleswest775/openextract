import OrganicLoader from './OrganicLoader';

export default function LoadingScreen() {
  return (
    <div className="flex-1 min-h-0 flex items-center justify-center bg-base">
      <OrganicLoader size={96} className="text-accent" />
    </div>
  );
}
